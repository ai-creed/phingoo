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
