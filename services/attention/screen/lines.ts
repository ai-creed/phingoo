import type { ScreenFrame, ScreenReading, ScreenState } from "../types.js";

export const UNKNOWN: ScreenReading = { state: "unknown", rule: "none" };

export function reading(state: ScreenState, rule: string): ScreenReading {
	return { state, rule };
}

/** Index of the last non-empty line, or -1. */
export function lastContentRow(frame: ScreenFrame): number {
	for (let i = frame.lines.length - 1; i >= 0; i--) {
		if (frame.lines[i].trim() !== "") return i;
	}
	return -1;
}

/** Whether only a running agent draws this, and no shell could have. */
export function isAgents({ state, rule, shellLike }: ScreenReading): boolean {
	return !shellLike && state !== "exited" && rule !== UNKNOWN.rule;
}

/** No line that a CLI prints as it quits is longer. */
const EXIT_LINE_LENGTH = 240;

/**
 * The row on which the lowest exit line ends, or -1. `isExit` gets the text and
 * its first row. In a narrow pane the terminal breaks the line at any character,
 * so a full row is read together with the rows below it.
 */
export function lastExitRow(
	{ lines, cols }: ScreenFrame,
	isExit: (line: string, row: number) => boolean,
): number {
	for (let row = lines.length - 1; row >= 0; row--) {
		let line = lines[row];
		for (let end = row; ; ) {
			if (isExit(line, row)) return end;
			// A space in the last column is not in the row's text.
			const goesOn = lines[end].length >= cols - 1;
			if (!goesOn || line.length > EXIT_LINE_LENGTH) break;
			if (++end === lines.length) break;
			line = line.padEnd(cols * (end - row)) + lines[end];
		}
	}
	return -1;
}

/** How far up the CLI's last words still say that it quit, seen for the first time. */
const NEAR_ROWS = 12;

/**
 * Reads a screen on which `last` is the last row that a CLI printed as it quit.
 * Only what stands below is read: an agent there was started after it.
 */
export function readBelowExit(
	frame: ScreenFrame,
	last: number,
	rule: string,
	read: (frame: ScreenFrame) => ScreenReading,
): ScreenReading {
	const lines = frame.lines.map((line, i) => (i <= last ? "" : line));
	const otherwise = read({ ...frame, lines });
	const next = lines.find((line) => line.trim() !== "") ?? "";
	const upTo = [...frame.lines.slice(0, last + 1), next].join("\n");
	const exit = { rule, upTo, otherwise };
	const isNear = lastContentRow(frame) - last < NEAR_ROWS;
	return isNear && !isAgents(otherwise)
		? { ...reading("exited", rule), exit }
		: { ...otherwise, exit };
}
