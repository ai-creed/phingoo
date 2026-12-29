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

export type ExitRows = { first: number; last: number };

/**
 * The exit lines on the screen, from the top. `isExit` gets the text and its first
 * row. In a narrow pane the terminal breaks the line at any character, so a full
 * row is read together with the rows below it.
 */
export function exitLinesOn(
	{ lines, cols }: ScreenFrame,
	isExit: (line: string, row: number) => boolean,
): ExitRows[] {
	const found: ExitRows[] = [];
	for (let row = lines.length - 1; row >= 0; row--) {
		let line = lines[row];
		for (let end = row; ; ) {
			if (isExit(line, row)) {
				found.unshift({ first: row, last: end });
				break;
			}
			// A space in the last column is not in the row's text.
			const goesOn = lines[end].length >= cols - 1;
			if (!goesOn || line.length > EXIT_LINE_LENGTH) break;
			if (++end === lines.length) break;
			line = line.padEnd(cols * (end - row)) + lines[end];
		}
	}
	return found;
}

/** How far up the CLI's last words still say that it quit, seen for the first time. */
const NEAR_ROWS = 12;

/**
 * Reads a screen that shows `exits`, the lines that a CLI prints as it quits. Only
 * what stands below the last one is read: an agent there was started after it.
 */
export function readBelowExits(
	frame: ScreenFrame,
	exits: readonly ExitRows[],
	rule: string,
	read: (frame: ScreenFrame) => ScreenReading,
): ScreenReading {
	const last = exits[exits.length - 1]?.last ?? -1;
	const lines = frame.lines.map((line, i) => (i <= last ? "" : line));
	const otherwise = read({ ...frame, lines });
	const exit = { rule, rows: exits.map(({ first }) => first), otherwise };
	const isNear = lastContentRow(frame) - last < NEAR_ROWS;
	return isNear && !isAgents(otherwise)
		? { ...reading("exited", rule), exit }
		: { ...otherwise, exit };
}
