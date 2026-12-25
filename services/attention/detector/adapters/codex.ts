import { lastContentRow } from "../screen-frame.js";
import type { AgentAdapter, ScreenFrame, ScreenReading } from "../types.js";
import { DEFAULT_SETTLE, UNKNOWN, reading } from "./shared.js";

// OpenAI Codex CLI (Rust TUI). Calibrated on recordings of codex-cli
// 0.150.0, 0.160.0 and 0.172.0 (benchmarks/attention/corpus/codex).
//
// Codex draws its live chrome at the bottom of the content, top to bottom:
//
//   • Working (12s • esc to interrupt)      status line, only while a turn runs
//   ──────────────────────────────────      (rule, newer versions)
//   › Ask Codex to do anything              composer (placeholder or draft)
//   ──────────────────────────────────
//     gpt-5.5 default · ~/repo              footer, 1-3 lines
//
// A dialog (command / patch approval, folder trust, hook review, sign-in)
// REPLACES the composer: a title, numbered options with a `›` cursor and a
// key hint as the last line. Menus the user opened (`/model`, …) look the
// same but are not the agent asking, so they are read as "unknown" and the
// state before them stands.

/** `• <header> (1m 02s • esc to interrupt)`, optionally `· 1 background terminal …`. */
const STATUS_LINE =
	/^\s{0,2}[•◦⠀-⣿] .*\((?:\d+[hms] ?){1,3} • esc to interrupt\)(?: · .*)?$/;
/** Footer hint that replaces "? for shortcuts" while a turn is streaming. */
const FOOTER_INTERRUPT = /(?:^|\s{2}|· )esc to interrupt\s*(?:·|$|\s{2})/;
const STATUS_DETAIL = /^\s{2}└ \S/;
const STATUS_BULLET = /^[•◦] \S/;
const STATUS_CUT_TIMER = /\((?:\d+[hms] ?){1,3} • e[sc tointerup]*…?$/;
const COMPOSER = /^› ?/;
const OPTION = /^\s{0,3}(?:[›>] )?\d+\. \S/;
const OPTION_CURSOR = /^\s{0,3}[›>] ?\d+\. \S/;
const DIALOG_HINT =
	/^\s*(?:Press enter to (?:confirm|continue)\b.*|enter(?:\/esc)? (?:confirm|continue)\b.*|.*\besc to (?:cancel|go back)\s*)$/i;
/** Start-up dialogs that are not phrased as a question. */
const KNOWN_BLOCKING_TITLE =
	/^(?:Hooks need review|Meet [A-Z][\w.-]*(?: [\w.-]+){0,3}|Sign in with ChatGPT.*|Welcome to Codex.*|Folder access|Update available.*)$/;
const QUESTION = /\?\s*$/;
const QUESTION_HEADER = /^\s*Question \d+\/\d+\b/;
const QUESTION_HINT = /\benter to submit (?:answer|all)\b/;
/**
 * An unrecovered turn error. "Conversation interrupted" is the user's Esc and
 * "Usage: /cmd" a mistyped slash command: neither is a failed turn.
 */
const ERROR_CELL = /^■ (?!Conversation interrupted\b|Usage: \/)\S/;
const TURN_BOUNDARY = /^(?:› |• |■ |✔ |✗ |✘ |─)/;
const BRAILLE_TITLE = /^[⠁-⣿] /;

function isBlank(line: string): boolean {
	return line.trim() === "";
}

/**
 * The model's own question (`request_user_input`, Plan mode):
 *   Question 1/1 (1 unanswered)
 *   Which database should the migration target?
 *   › 1. Postgres (Recommended)  …
 *   tab to add notes | enter to submit answer | esc to interrupt
 */
function readQuestion(
	lines: readonly string[],
	end: number,
): ScreenReading | null {
	if (!QUESTION_HINT.test(lines[end])) return null;
	for (let i = end - 1; i >= Math.max(0, end - 16); i--) {
		if (QUESTION_HEADER.test(lines[i])) {
			const text = lines.slice(i + 1, end).find((l) => !isBlank(l));
			return reading("waiting", "codex.question", text?.trim() ?? null);
		}
	}
	return null;
}

/** Dialog owning the bottom of the screen, or null. */
function readDialog(
	lines: readonly string[],
	end: number,
): ScreenReading | null {
	// The key hint is the dialog's last line (the sign-in screen puts it
	// after a blank line; nothing but blanks may follow it).
	if (!DIALOG_HINT.test(lines[end])) return null;
	let firstOption = -1;
	let hasCursor = false;
	let options = 0;
	const top = Math.max(0, end - 24);
	for (let i = end - 1; i >= top; i--) {
		const line = lines[i];
		if (OPTION.test(line)) {
			firstOption = i;
			options++;
			if (OPTION_CURSOR.test(line)) hasCursor = true;
		} else if (options > 0 && !isBlank(line) && !/^\s{3,}\S/.test(line)) {
			// First non-option, non-continuation line above the options.
			break;
		}
	}
	if (firstOption < 0 || !hasCursor) {
		// A hint with no option list under it: a dialog mid-transition
		// ("Trusting hooks…") or one this adapter cannot read. Not the
		// composer either way.
		return reading("unknown", "codex.unread-dialog");
	}

	// The dialog body: contiguous text above the options, up to the blank
	// line(s) that separate it from the transcript.
	const body: string[] = [];
	let blanks = 0;
	for (let i = firstOption - 1; i >= Math.max(0, firstOption - 16); i--) {
		const line = lines[i];
		if (isBlank(line)) {
			// Two blank lines in a row end the dialog (single ones are its
			// own paragraph spacing).
			if (++blanks > 1 && body.length > 0) break;
			continue;
		}
		blanks = 0;
		if (/^\S/.test(line) && TURN_BOUNDARY.test(line)) break;
		body.unshift(line.trim());
	}
	const known = body.find((l) => KNOWN_BLOCKING_TITLE.test(l));
	if (known) return reading("waiting", "codex.startup-dialog", known);
	// Sentences of the body that end in "?" (wrapped lines are re-joined).
	const question = body
		.join(" ")
		.split(/(?<=[.?!:])\s+/)
		.find((s) => QUESTION.test(s));
	if (question) {
		const command = body.find((l) => /^\$ /.test(l));
		return reading(
			"waiting",
			"codex.approval",
			command ? `${question} ${command}` : question,
		);
	}
	// A picker the user opened themselves: not a state of the agent.
	return reading("unknown", "codex.user-menu");
}

export function readCodexScreen(frame: ScreenFrame): ScreenReading {
	const { lines } = frame;
	const end = lastContentRow(frame);
	if (end < 0) return UNKNOWN;

	const dialog = readQuestion(lines, end) ?? readDialog(lines, end);
	if (dialog) return dialog;

	// The composer is the last `›` line near the bottom; below it only the
	// footer (or a slash-command popup) may follow.
	let composer = -1;
	for (let i = end; i >= Math.max(0, end - 14); i--) {
		if (COMPOSER.test(lines[i]) && !OPTION_CURSOR.test(lines[i])) {
			composer = i;
			break;
		}
	}
	if (composer < 0) return UNKNOWN;

	if (/^› Error loading configuration\b/.test(lines[composer])) {
		// Codex prints this where the composer would be, then exits.
		return reading("failed", "codex.config-error", lines[composer].slice(2));
	}
	for (let i = composer + 1; i <= end; i++) {
		if (FOOTER_INTERRUPT.test(lines[i])) {
			return reading("working", "codex.footer-interrupt");
		}
		// A prompt submitted before the background server is up: the footer
		// is replaced by "Waiting for startup · esc cancel" until it starts.
		if (/^\s*Waiting for startup\b/.test(lines[i])) {
			return reading("working", "codex.waiting-for-startup");
		}
	}

	// Walk up from the composer over blank lines and the rule to the first
	// content line: the status line, or the last transcript cell.
	let above = composer - 1;
	while (above >= 0 && (isBlank(lines[above]) || /^─+$/.test(lines[above]))) {
		above--;
	}
	// Newer versions hang a detail line under the status line
	// ("  └ Tip: …"); a header too long for the width is cut with "…",
	// which also cuts the "(12s • esc to interrupt)" part.
	let status = above;
	let details = 0;
	while (status > 0 && details < 3 && STATUS_DETAIL.test(lines[status])) {
		status--;
		details++;
	}
	if (status >= 0 && STATUS_LINE.test(lines[status])) {
		return reading("working", "codex.status-line");
	}
	if (status >= 0 && STATUS_BULLET.test(lines[status])) {
		// A status header too long for the width is cut, taking some or all
		// of "(12s • esc to interrupt)" with it. Transcript text wraps
		// instead, so a bullet line that is cut right above the composer
		// can only be the status line.
		const line = lines[status];
		if (
			STATUS_CUT_TIMER.test(line) ||
			line.endsWith("…") ||
			line.length >= frame.cols - 1
		) {
			return reading("working", "codex.status-line-truncated");
		}
	}
	if (frame.title && BRAILLE_TITLE.test(frame.title)) {
		return reading("working", "codex.title-spinner");
	}

	// Idle. If the last transcript cell is an error block, the turn failed.
	for (let i = above; i >= Math.max(0, above - 6); i--) {
		const line = lines[i];
		if (ERROR_CELL.test(line)) {
			return reading("failed", "codex.error-cell", line.slice(2).trim());
		}
		if (isBlank(line) || TURN_BOUNDARY.test(line)) break;
	}
	return reading("done", "codex.idle-composer");
}

export const codexAdapter: AgentAdapter = {
	id: "codex",
	label: "Codex",
	binaries: ["codex"],
	titlePattern: /\bcodex\b/i,
	// Codex keeps its status line (or the footer hint / title spinner) up for
	// the whole turn, tool calls included: across the corpus no stretch of a
	// running turn longer than 0.12 s reads as idle, so "done" needs far
	// less than the default 900 ms to be believed.
	settle: { ...DEFAULT_SETTLE, done: 400 },
	readScreen: readCodexScreen,
};
