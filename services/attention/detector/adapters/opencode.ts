import { lastContentRow } from "../screen-frame.js";
import type { AgentAdapter, ScreenFrame, ScreenReading } from "../types.js";
import { DEFAULT_SETTLE, UNKNOWN, reading, unbox } from "./shared.js";

// opencode (and its fork, Kilo Code CLI) is a full-screen TUI. Bottom-up it
// draws EITHER
//   a footer line  ("<cwd> … ctrl+p commands", or while a turn runs
//   "⬝■■⬝ esc interrupt …"), above it the input box (a "┃" bar closed by a
//   "╹▀▀▀" rule) with the agent/model line,
// OR a dialog that replaces both: a "┃" block titled "△ Permission required"
// (or a question) whose last line carries the key hints
// ("⇆ select  enter confirm"). Everything above is transcript.
const INTERRUPT = /\besc (?:again to )?interrupt\b/i;
const DIALOG_KEYS =
	/\benter (?:confirm|submit|select)\b|\bAllow once\b.*\bReject\b/i;
const DIALOG_TITLE = /^\s*┃\s*(?:△\s*)?(Permission required|.*\?)\s*$/i;
const BAR = /^\s*┃/;
const MARGIN_BAR = /^ {0,4}┃/;
const BOX_END = /^\s*╹▀{6,}/;
const FOOTER = /ctrl\+p\b|\bcommands\s*$/;
// "▣  Build · Scripted · 12.3s" / "· interrupted": a finished assistant turn.
const TURN_MARK = /^\s*▣\s+\S/;
const TURN_FINISHED =
	/·\s*(?:\d+(?:\.\d+)?\s*(?:ms|s|m|h)\b.*|interrupted)\s*$/i;

function readFamilyScreen(id: string, frame: ScreenFrame): ScreenReading {
	const end = lastContentRow(frame);
	if (end < 0) return UNKNOWN;
	const lines = frame.lines;

	// Dialog: the key-hint line sits in the last three rows, inside a bar
	// block, and there is no input-box rule below it.
	for (let i = end; i >= Math.max(0, end - 2); i--) {
		if (!BAR.test(lines[i]) || !DIALOG_KEYS.test(lines[i])) continue;
		let title: string | null = null;
		for (let j = i - 1; j >= Math.max(0, i - 30) && BAR.test(lines[j]); j--) {
			if (DIALOG_TITLE.test(lines[j]))
				title = unbox(lines[j]).replace(/^△\s*/, "");
		}
		const detail = describeDialog(lines, i) ?? title;
		return reading("waiting", `${id}.dialog`, detail);
	}

	const tail = lines.slice(Math.max(0, end - 2), end + 1);
	if (tail.some((l) => INTERRUPT.test(l))) {
		return reading("working", `${id}.interrupt-hint`);
	}

	// Idle: the closed input box with a footer under it (session view) or
	// the home screen's box.
	let box = -1;
	for (let i = end; i >= Math.max(0, end - 20); i--) {
		if (BOX_END.test(lines[i])) {
			box = i;
			break;
		}
	}
	if (box < 0 || !lines.slice(box + 1, end + 1).some((l) => FOOTER.test(l))) {
		return UNKNOWN;
	}
	// A session view with nothing at all above the input: the first prompt
	// was just submitted and the session is still being set up (snapshot,
	// first request). The home screen has its logo there, a session at
	// least the user's message. Recorded on Kilo CLI (several seconds on
	// its first turn); opencode itself goes from home straight to the message.
	let inputTop = box;
	while (inputTop > 0 && BAR.test(lines[inputTop - 1])) inputTop--;
	if (inputTop > 0 && lines.slice(0, inputTop).every((l) => l.trim() === "")) {
		return reading("working", `${id}.session-starting`);
	}
	const error = turnError(lines, box);
	if (error) return reading("failed", `${id}.turn-error`, error);
	return reading("done", `${id}.idle-prompt`);
}

/** "Shell command: $ node a.js" from the rows above the key hints. */
function describeDialog(
	lines: readonly string[],
	hintRow: number,
): string | null {
	const parts: string[] = [];
	for (
		let j = hintRow - 1;
		j >= Math.max(0, hintRow - 12) && BAR.test(lines[j]);
		j--
	) {
		const text = unbox(lines[j]).replace(/^[△#]\s*/, "");
		if (text) parts.unshift(text);
	}
	return parts.length ? parts.join(" · ") : null;
}

/**
 * An unrecovered model error is printed as its own bar block right above the
 * last turn mark, and that turn never gets a duration. A finished turn shows
 * "· 4.6s", a cancelled one "· interrupted", a denied tool call leaves the
 * unbarred "$ command" line.
 */
function turnError(lines: readonly string[], boxRow: number): string | null {
	let mark = -1;
	for (let i = boxRow - 1; i >= 0; i--) {
		if (TURN_MARK.test(lines[i])) {
			mark = i;
			break;
		}
	}
	if (mark < 0 || TURN_FINISHED.test(lines[mark])) return null;
	// Bar blocks of this turn, top to bottom. Transcript bars sit in the left
	// margin; a toast drawn over the top-right corner has its own bar far to
	// the right and must not glue two blocks together.
	let top = mark - 1;
	while (top >= 0 && !TURN_MARK.test(lines[top])) top--;
	const blocks: string[][] = [];
	let current: string[] | null = null;
	let lastBarRow = -1;
	for (let i = top + 1; i < mark; i++) {
		if (MARGIN_BAR.test(lines[i])) {
			if (!current) blocks.push((current = []));
			const text = unbox(lines[i].replace(/\s{3,}┃.*$/, ""));
			if (text) current.push(text);
			lastBarRow = i;
		} else {
			current = null;
		}
	}
	// The prompt is the first block; an error block is a later one that is
	// the last thing printed before the turn mark.
	if (blocks.length < 2 || lastBarRow < 0) return null;
	if (lines.slice(lastBarRow + 1, mark).some((l) => l.trim() !== ""))
		return null;
	const block = blocks[blocks.length - 1];
	// Tool blocks start with the command or the tool glyph, not prose.
	if (block.length === 0 || /^[$#→←✱%]/.test(block[0])) return null;
	return block.join(" ");
}

export function readOpencodeScreen(frame: ScreenFrame): ScreenReading {
	return readFamilyScreen("opencode", frame);
}

/** Shared with the Kilo adapter (`kilo.ts`). */
export function readOpencodeFamilyScreen(
	id: string,
	frame: ScreenFrame,
): ScreenReading {
	return readFamilyScreen(id, frame);
}

export const opencodeAdapter: AgentAdapter = {
	id: "opencode",
	label: "opencode",
	binaries: ["opencode"],
	titlePattern: /^(?:OpenCode\b|OC \| )/,
	settle: { ...DEFAULT_SETTLE, done: 300 },
	readScreen: readOpencodeScreen,
};
