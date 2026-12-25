import { lastContentRow } from "../screen-frame.js";
import type { AgentAdapter, ScreenFrame, ScreenReading } from "../types.js";
import { DEFAULT_SETTLE, UNKNOWN, reading } from "./shared.js";

// pi (`@mariozechner/pi-coding-agent`) draws, bottom-up: a status line
// (tokens … model), the working directory, and the input between two rules.
// Above the upper rule is the transcript; while a turn runs its last line is
// a spinner ("⠸ Working..."). A failed turn ends with "Error: 403 …" there,
// an interrupted one with "Operation aborted". pi has no permission prompts
// of its own (tools run unasked), so it never reads as waiting.
const RULE = /^─{10,}\s*$/;
const SPINNER = /^\s?[\u2800-\u28ff]\s+\S/u;
const ERROR_LINE = /^\s?Error: \S/;

export function readPiScreen(frame: ScreenFrame): ScreenReading {
	const end = lastContentRow(frame);
	if (end < 0) return UNKNOWN;
	const lines = frame.lines;

	// The two rules of the input, within the bottom rows.
	const rules: number[] = [];
	for (let i = end; i >= Math.max(0, end - 14) && rules.length < 2; i--) {
		if (RULE.test(lines[i])) rules.push(i);
	}
	if (rules.length < 2 || end - rules[0] > 3) return UNKNOWN;
	const top = rules[1];

	let last = top - 1;
	while (last >= 0 && lines[last].trim() === "") last--;
	if (last < 0) return reading("done", "pi.idle-prompt");
	if (SPINNER.test(lines[last])) return reading("working", "pi.spinner");
	let first = last;
	while (first > 0 && lines[first - 1].trim() !== "") first--;
	if (ERROR_LINE.test(lines[first])) {
		return reading(
			"failed",
			"pi.turn-error",
			lines
				.slice(first, last + 1)
				.map((l) => l.trim())
				.join(" "),
		);
	}
	return reading("done", "pi.idle-prompt");
}

export const piAdapter: AgentAdapter = {
	id: "pi",
	label: "pi",
	binaries: ["pi"],
	titlePattern: null,
	settle: { ...DEFAULT_SETTLE, done: 300 },
	readScreen: readPiScreen,
};
