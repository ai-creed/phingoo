import { bottomLines } from "../screen-frame.js";
import type { AgentAdapter, ScreenFrame, ScreenReading } from "../types.js";
import { DEFAULT_SETTLE, UNKNOWN, findLine, reading, unbox } from "./shared.js";

// Fallback for an agent CLI with no dedicated adapter. It only trusts the two
// conventions nearly every agent TUI shares, read from the live chrome at the
// bottom of the screen: an interrupt hint while a turn runs, and a selection
// menu with a confirm hint while a decision is pending.
const INTERRUPT_HINT =
	/\b(?:esc|escape|ctrl\s*\+\s*c|ctrl-c)\b[^\n]{0,12}\bto (?:interrupt|cancel|stop)\b/i;
const CONFIRM_HINT =
	/\b(?:enter|return|↵|⏎)\b[^\n]{0,10}\bto (?:confirm|select|continue|submit|approve)\b|\(y\/n\)|\[y\/n\]|\[Y\/n\]|\[y\/N\]/i;
const MENU_CURSOR = /^\s*[│┃|]?\s*[❯›>▶●◉]\s+\S/;

export function readGenericScreen(frame: ScreenFrame): ScreenReading {
	const tail = bottomLines(frame, 14);
	if (tail.length === 0) return UNKNOWN;
	const confirm = findLine(tail, CONFIRM_HINT);
	if (confirm && (tail.some((l) => MENU_CURSOR.test(l)) || /y\/n/i.test(confirm))) {
		const question = [...tail]
			.reverse()
			.map(unbox)
			.find((l) => /\?\s*$/.test(l));
		return reading("waiting", "generic.confirm-menu", question ?? null);
	}
	if (findLine(tail.slice(-6), INTERRUPT_HINT)) {
		return reading("working", "generic.interrupt-hint");
	}
	return UNKNOWN;
}

export const genericAdapter: AgentAdapter = {
	id: "generic",
	label: "Agent",
	binaries: [],
	titlePattern: null,
	settle: DEFAULT_SETTLE,
	readScreen: readGenericScreen,
};
