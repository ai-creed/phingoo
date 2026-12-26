import type { ScreenReading, SettleTimes } from "../types.js";

// Defaults. "working" is believed at once (a spinner cannot be half-painted
// into existence), "waiting" needs two coalesced frames, and "done" must
// outlast the gap between two tool calls, when the spinner briefly vanishes.
export const DEFAULT_SETTLE: SettleTimes = {
	working: 0,
	waiting: 250,
	done: 900,
	failed: 500,
};

export const UNKNOWN: ScreenReading = {
	state: "unknown",
	rule: "none",
	detail: null,
};

export function reading(
	state: ScreenReading["state"],
	rule: string,
	detail: string | null = null,
): ScreenReading {
	return { state, rule, detail };
}

/** First line in `lines` matching `re`, trimmed; null when none. */
export function findLine(lines: readonly string[], re: RegExp): string | null {
	for (const l of lines) if (re.test(l)) return l.trim();
	return null;
}

/** Strip box-drawing borders and padding from a TUI line. */
export function unbox(line: string): string {
	return line.replace(/^[\s│┃|╭╰╮╯─━]+|[\s│┃|╭╰╮╯─━]+$/g, "");
}
