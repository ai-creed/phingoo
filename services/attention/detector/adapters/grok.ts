import { lastContentRow } from "../screen-frame.js";
import type { AgentAdapter, ScreenFrame, ScreenReading } from "../types.js";
import { DEFAULT_SETTLE, UNKNOWN, reading } from "./shared.js";

// Grok CLI (`@vibe-kit/grok-cli`) draws, bottom-up: a status line
// ("⏸ auto-edit: off (shift + tab)  ≋ <model>"), a rounded input box, and
// above it the transcript ("> prompt", "⏺ message or tool call", "⎿ tool
// result"). While a request runs the last transcript line is a spinner:
// "| Calibrating... (1s · ↑ 821 tokens · esc to interrupt)". A confirmation
// replaces the input box and the status line: a question, numbered choices
// and "↑↓ navigate • Enter select • Esc cancel" as the last line.
const DIALOG_HINT = /^\s*↑↓ navigate\b.*\bEnter select\b/;
const CHOICE = /^\s*(?:[❯>]\s*)?\d\.\s+\S/;
const QUESTION = /\?\s*$/;
const BOX_TOP = /^\s*╭─{6,}/;
const BOX_BOTTOM = /^\s*╰─{6,}/;
const SPINNER = /\(\d+s\b[^)]*\besc to interrupt\)\s*$/;
const ERROR_ENTRY = /^\s*⏺\s+(Sorry, I encountered an error\b.*)$/;
const ENTRY = /^\s{0,3}(?:⏺|>)\s+\S/;
const TOOL_RESULT = /^\s*⎿\s+\S/;

export function readGrokScreen(frame: ScreenFrame): ScreenReading {
	const end = lastContentRow(frame);
	if (end < 0) return UNKNOWN;
	const lines = frame.lines;

	if (DIALOG_HINT.test(lines[end])) {
		let choices = 0;
		let question: string | null = null;
		for (let i = end - 1; i >= Math.max(0, end - 12); i--) {
			const line = lines[i].trim();
			if (line === "") continue;
			if (CHOICE.test(lines[i])) choices++;
			else if (QUESTION.test(line)) {
				question = line;
				break;
			} else break;
		}
		if (choices >= 2) return reading("waiting", "grok.dialog", question);
	}

	// The input box within the bottom rows.
	let bottom = -1;
	for (let i = end; i >= Math.max(0, end - 3); i--) {
		if (BOX_BOTTOM.test(lines[i])) {
			bottom = i;
			break;
		}
	}
	if (bottom < 0) return UNKNOWN;
	let top = -1;
	for (let i = bottom - 1; i >= Math.max(0, bottom - 12); i--) {
		if (BOX_TOP.test(lines[i])) {
			top = i;
			break;
		}
	}
	if (top < 0) return UNKNOWN;

	let last = top - 1;
	while (last >= 0 && lines[last].trim() === "") last--;
	if (last < 0) return reading("done", "grok.idle-prompt");
	if (SPINNER.test(lines[last])) return reading("working", "grok.spinner");
	// A tool result as the very last thing: the agent loop sends it back to
	// the model, and Grok CLI paints no spinner for that request until the
	// first token arrives.
	if (TOOL_RESULT.test(lines[last])) {
		return reading("working", "grok.tool-result");
	}
	// The last entry (it may wrap over several lines).
	for (let i = last; i >= Math.max(0, last - 8); i--) {
		if (!ENTRY.test(lines[i])) continue;
		const error = ERROR_ENTRY.exec(lines[i]);
		if (error) {
			return reading(
				"failed",
				"grok.turn-error",
				[error[1], ...lines.slice(i + 1, last + 1)]
					.map((l) => l.trim())
					.join(" "),
			);
		}
		break;
	}
	return reading("done", "grok.idle-prompt");
}

export const grokAdapter: AgentAdapter = {
	id: "grok",
	label: "Grok CLI",
	binaries: ["grok"],
	titlePattern: null,
	settle: DEFAULT_SETTLE,
	readScreen: readGrokScreen,
};
