import { lastContentRow } from "../screen-frame.js";
import type { AgentAdapter, ScreenFrame, ScreenReading } from "../types.js";
import { DEFAULT_SETTLE, UNKNOWN, reading, unbox } from "./shared.js";

// Continue CLI (`cn`) draws, bottom-up: a status line (branch … "◉ Continue
// CLI"), one rounded box, and above the box the transcript. The box is
// EITHER the input ("│ ● ▋Ask anything, …") OR a permission dialog (the tool
// call, "Would you like to continue?", options with a ">" cursor). While a
// turn runs the last transcript line is the spinner "⠧⠝⠏ ( 7s • esc to
// interrupt )" — and it stays painted while the dialog is up, so the dialog
// is checked first.
const BOX_TOP = /^\s*╭─{6,}/;
const BOX_BOTTOM = /^\s*╰─{6,}/;
const OPTION_CURSOR = /^\s*│\s*>\s+\S/;
const QUESTION = /\?\s*$/;
const SPINNER = /\(\s*\d+\s*[smh][^)]*\besc to interrupt\s*\)\s*$/i;
const ERROR_LINE = /^\s?Error: \S/;

export function readContinueScreen(frame: ScreenFrame): ScreenReading {
	const end = lastContentRow(frame);
	if (end < 0) return UNKNOWN;
	const lines = frame.lines;

	// The box: its bottom edge is the last or second-to-last content row.
	let bottom = -1;
	for (let i = end; i >= Math.max(0, end - 2); i--) {
		if (BOX_BOTTOM.test(lines[i])) {
			bottom = i;
			break;
		}
	}
	if (bottom < 0) return UNKNOWN;
	let top = -1;
	for (let i = bottom - 1; i >= Math.max(0, bottom - 40); i--) {
		if (BOX_TOP.test(lines[i])) {
			top = i;
			break;
		}
		if (!/^\s*│/.test(lines[i])) break;
	}
	if (top < 0) return UNKNOWN;

	const box = lines.slice(top + 1, bottom).map(unbox);
	const content = box.filter((l) => l !== "");
	const question = content.find((l) => QUESTION.test(l));
	if (
		question &&
		lines.slice(top + 1, bottom).some((l) => OPTION_CURSOR.test(l))
	) {
		const subject = content[0] !== question ? content[0] : null;
		return reading(
			"waiting",
			"continue.permission",
			subject ? `${subject}: ${question}` : question,
		);
	}

	// The last transcript block above the box.
	let last = top - 1;
	while (last >= 0 && lines[last].trim() === "") last--;
	if (last < 0) return reading("done", "continue.idle-prompt");
	if (SPINNER.test(lines[last])) {
		return reading("working", "continue.spinner");
	}
	let first = last;
	while (first > 0 && lines[first - 1].trim() !== "") first--;
	if (ERROR_LINE.test(lines[first])) {
		return reading(
			"failed",
			"continue.turn-error",
			lines
				.slice(first, last + 1)
				.map((l) => l.trim())
				.join(" "),
		);
	}
	return reading("done", "continue.idle-prompt");
}

export const continueAdapter: AgentAdapter = {
	id: "continue",
	label: "Continue CLI",
	binaries: ["cn"],
	titlePattern: null,
	settle: { ...DEFAULT_SETTLE, done: 300 },
	readScreen: readContinueScreen,
};
