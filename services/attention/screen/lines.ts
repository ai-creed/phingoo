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
