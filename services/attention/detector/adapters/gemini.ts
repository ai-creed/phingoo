import { bottomLines } from "../screen-frame.js";
import type { AgentAdapter, ScreenFrame, ScreenReading } from "../types.js";
import { DEFAULT_SETTLE, UNKNOWN, reading, unbox } from "./shared.js";

// Gemini CLI (and its fork Qwen Code, see `qwen.ts`) draws, bottom-up:
//
//   footer        workspace / branch / sandbox / model (1-3 lines)
//   input box     " >   Type your message or @path/to/file"
//   mode line     " Shift+Tab to accept edits"            (Gemini only)
//   status row    " ⠧ Thinking... (esc to cancel, 3s)"    while a turn runs
//   transcript    everything above; it may quote anything
//
// A dialog (tool approval, quota, folder trust, sign-in) REPLACES the status
// row, the input box and the footer: it is a box with a radio list whose
// cursor line is "● 1. Allow once", and nothing live is drawn below it.
//
// So the three live states are told apart by position, not by words alone:
//   waiting  a radio cursor line with no input box and no spinner below it
//   working  a spinner line with "esc to cancel" just above the input box
//   done     the input box with no spinner above it
//   failed   done, and the last transcript block is an API error
// A dialog or spinner QUOTED in the transcript always has the real input box
// (or the real spinner) below it, so it is never read as live.
//
// Calibrated on corpus recordings of @google/gemini-cli 0.54.4, 0.62.0 and
// 0.70.0 (real screens under tests/fixtures/attention/gemini/).

export type GeminiDialect = {
	id: string;
	/** Input-box line: prompt glyph, then the typed text or the placeholder. */
	prompt: RegExp;
	/** The input box sits within this many lines of the bottom of the content. */
	promptDepth: number;
	/** The status row sits within this many lines above the input box. */
	statusReach: number;
	/** First line of an unrecovered API error in the transcript. */
	errorLine: RegExp;
	/** Lines that may follow the error line inside the same error block. */
	errorTail: RegExp;
	/** Live chrome between the input box and the transcript. */
	chrome: RegExp;
	/** Dialog headings whose list has a cursor but no numbers. */
	plainMenuHeading: RegExp | null;
	/** Terminal-title states, when the CLI sets them. */
	title(title: string): ScreenReading["state"] | null;
};

// The status row starts with a braille spinner glyph. Its text varies
// ("Thinking...", a tip, "Executing Hooks: …", nothing at all) and wraps on
// narrow terminals, so right above the input box the glyph alone is the
// signal; anywhere else the "esc to cancel" hint is required as well.
const STATUS_ROW = /^\s*[\u2800-\u28ff]/;
const SPINNER = /^\s*[\u2800-\u28ff].*\besc to cancel\b/;
const RADIO_CURSOR = /^\s*[│┃]?\s*[●›❯]\s+\d+\.\s+\S/;
const RADIO_OPTION = /^\s*[│┃]?\s*(?:[●›❯]\s+)?\d+\.\s+\S/;
const PLAIN_CURSOR = /^\s*[│┃]?\s*[›❯]\s+\S/;
const QUESTION = /\?\s*$/;
const QUEUED = /^\s*Queued \(press ↑ to edit\):/;

function lastIndex(
	lines: readonly string[],
	re: RegExp,
	from: number,
	to: number,
): number {
	for (let i = Math.min(to, lines.length - 1); i >= Math.max(0, from); i--) {
		if (re.test(lines[i])) return i;
	}
	return -1;
}

/** The dialog's question, or failing that its first line of text. */
function dialogDetail(lines: readonly string[], cursor: number): string | null {
	let topText: string | null = null;
	for (let i = cursor - 1; i >= Math.max(0, cursor - 14); i--) {
		// The top border of the dialog box ends the search.
		if (/^\s*[╭┌][─━]{4,}/.test(lines[i])) break;
		if (RADIO_OPTION.test(lines[i])) continue;
		const text = unbox(lines[i]);
		if (!text) continue;
		if (QUESTION.test(text)) return text;
		topText = text;
	}
	return topText;
}

export function readGeminiFamilyScreen(
	frame: ScreenFrame,
	d: GeminiDialect,
): ScreenReading {
	const tail = bottomLines(frame, 60);
	const fromTitle = (): ScreenReading => {
		const state = frame.title ? d.title(frame.title) : null;
		return state ? reading(state, `${d.id}.title`) : UNKNOWN;
	};
	if (tail.length === 0) return fromTitle();
	const end = tail.length - 1;

	const prompt = lastIndex(tail, d.prompt, end - d.promptDepth + 1, end);
	const spinner =
		prompt >= 0
			? lastIndex(tail, STATUS_ROW, prompt - d.statusReach, prompt - 1)
			: lastIndex(tail, SPINNER, end - 7, end);

	// 1. A live dialog: nothing live (input box, spinner) below its cursor.
	const below = Math.max(prompt, spinner);
	const cursor = lastIndex(tail, RADIO_CURSOR, below + 1, end);
	if (cursor >= 0) {
		let options = 0;
		for (let i = Math.max(0, cursor - 8); i <= Math.min(end, cursor + 8); i++) {
			if (RADIO_OPTION.test(tail[i])) options++;
		}
		if (options >= 2) {
			return reading("waiting", `${d.id}.dialog`, dialogDetail(tail, cursor));
		}
	}
	if (d.plainMenuHeading && below < 0) {
		const heading = lastIndex(tail, d.plainMenuHeading, 0, end);
		if (heading >= 0 && lastIndex(tail, PLAIN_CURSOR, heading + 1, end) >= 0) {
			return reading("waiting", `${d.id}.menu`, unbox(tail[heading]));
		}
	}

	// 2. A turn in progress.
	if (spinner >= 0) return reading("working", `${d.id}.spinner`);
	// A prompt submitted while the CLI was still starting up is queued and
	// runs by itself: "Queued (press ↑ to edit):" above the status row.
	if (
		prompt >= 0 &&
		lastIndex(tail, QUEUED, prompt - d.statusReach - 6, prompt - 1) >= 0
	) {
		return reading("working", `${d.id}.queued`);
	}

	// 3. The input box with no spinner: the turn is over.
	if (prompt >= 0) {
		// The turn failed if the LAST transcript block is an API error: walk
		// up over the chrome above the input box, then over the error's own
		// trailing lines, and see whether the error line is what comes next.
		let i = prompt - 1;
		while (i >= 0 && i >= prompt - d.statusReach && d.chrome.test(tail[i])) i--;
		// Blank lines do not count: Qwen pins the input box to the bottom of
		// the alternate screen, far below a short transcript.
		for (let seen = 0; i >= 0 && seen < 10; i--) {
			const line = tail[i];
			if (line.trim() === "") continue;
			if (d.errorLine.test(line)) {
				return reading(
					"failed",
					`${d.id}.api-error`,
					unbox(line).slice(0, 200),
				);
			}
			if (!d.errorTail.test(line)) break;
			seen++;
		}
		return reading("done", `${d.id}.idle-prompt`);
	}
	return fromTitle();
}

// "◇  Ready (repo)", "✦  Working… (repo)", "✋  Action Required (repo)".
const TITLE = /^\s*(?:(◇)\s+Ready|(✦)\s+Working|(✋)\s+Action Required)\b/u;

export const GEMINI_DIALECT: GeminiDialect = {
	id: "gemini",
	prompt: /^\s{0,3}[│┃]?\s?[>!*]\s{1,3}(?:\S.*)?$/,
	promptDepth: 9,
	statusReach: 6,
	errorLine: /^\s*✕\uFE0E?\s+\[?(?:API Error|Error)\b/u,
	// "ℹ This request failed. Press F12 …" and wrapped continuation lines.
	errorTail: /^\s*(?:ℹ\s|\s{2,}\S|$)/,
	// Rules, the mode line, and the status row when no turn is running.
	chrome:
		/^\s*(?:[─━▄▀═]{6,}.*|.*\? for shortcuts\s*|.*Shift\+Tab.*|Executing Hooks?:.*|)$/,
	plainMenuHeading: null,
	title(title) {
		const m = TITLE.exec(title);
		if (!m) return null;
		return m[1] ? "done" : m[2] ? "working" : "waiting";
	},
};

export function readGeminiScreen(frame: ScreenFrame): ScreenReading {
	return readGeminiFamilyScreen(frame, GEMINI_DIALECT);
}

export const geminiAdapter: AgentAdapter = {
	id: "gemini",
	label: "Gemini CLI",
	binaries: ["gemini"],
	titlePattern: /\bgemini\b/i,
	settle: { ...DEFAULT_SETTLE, done: 400 },
	readScreen: readGeminiScreen,
};
