import { bottomLines, lastContentRow } from "../screen-frame.js";
import type { AgentAdapter, ScreenFrame, ScreenReading } from "../types.js";
import { DEFAULT_SETTLE, UNKNOWN, findLine, reading, unbox } from "./shared.js";

// Fallback for an agent CLI with no dedicated adapter. It only trusts the
// conventions nearly every agent TUI shares, read from the live chrome at the
// bottom of the screen: an interrupt hint while a turn runs, a selection menu
// or yes/no question with a confirm hint while a decision is pending, and an
// input prompt framed by a rule when the turn is over.
//
// The wording below is the union of what the recorded CLIs print ("esc to
// interrupt", "esc interrupt", "ctrl+c interrupt", "esc cancel", "(esc to
// cancel)"; "enter to select", "enter confirm", "Enter select",
// "(Y)es/(N)o [Yes]:", "[y] Approve  [n] Deny").
const INTERRUPT_HINT =
	/\b(?:esc|escape|ctrl\s*\+\s*c|ctrl-c)\b(?:\s+(?:press\s+)?again)?\s+(?:to\s+)?(?:interrupt|cancel|stop)\b/i;
const ENTER_HINT =
	/\b(?:enter|return|↵|⏎)\b[^\n]{0,10}?\b(?:to\s+)?(?:confirm|select|continue|submit|approve)\b/i;
// A line made of nothing but key buttons: "[y] Approve   [n] Deny".
const KEY_BUTTONS =
	/^\s*[│┃|]?\s*\[y\]\s*(?:Approve|Yes|Allow)\s+\[n\]\s*(?:Deny|No|Reject)\s*[│┃|]?\s*$/i;
// A yes/no question only counts while nothing has been typed after it.
const YES_NO_OPEN =
	/(?:\(y\/n\)|\[y\/n\]|\[Y\/n\]|\[y\/N\]|\(Y\)es\/\(N\)o[^\n]*\]|\[\(y\)es,\s*\(n\)o\])\s*[:?]?\s*$/;
const MENU_CURSOR = /^\s*[│┃|]?\s*[❯›>▶●◉→]\s+\S/;
const NUMBERED_CHOICE = /^\s*[│┃|]?\s*(?:[❯›>→]\s*)?\d+\.\s+\S/;
const BUTTON_ROW = /\b(?:Allow|Yes|Approve)\b.*\b(?:Deny|Reject|No)\b/;
const RULE = /^\s*[│┃]?\s*[─━╭╰╹▀]{8,}/;
const PROMPT = /^\s*[│┃]?\s*(?:[a-z][a-z-]*>|[>❯›])(?:\s.*)?$/;

/** A rule directly above `row`, or above up to three unbroken lines (aider lists the files in the chat there). */
function ruleAbove(lines: readonly string[], row: number): boolean {
	for (let i = row - 1; i >= Math.max(0, row - 4); i--) {
		if (RULE.test(lines[i])) return true;
		if (lines[i].trim() === "") return false;
	}
	return false;
}

export function readGenericScreen(frame: ScreenFrame): ScreenReading {
	const tail = bottomLines(frame, 14);
	if (tail.length === 0) return UNKNOWN;
	const question = () =>
		[...tail]
			.reverse()
			.map(unbox)
			.find((l) => /\?\s*$/.test(l)) ?? null;

	const lastLine = tail[tail.length - 1];
	if (YES_NO_OPEN.test(lastLine)) {
		return reading("waiting", "generic.yes-no", unbox(lastLine));
	}
	const confirm = findLine(tail, ENTER_HINT);
	const choices = tail.filter((l) => NUMBERED_CHOICE.test(l)).length;
	if (
		confirm &&
		(tail.some((l) => MENU_CURSOR.test(l)) ||
			choices >= 2 ||
			tail.some((l) => BUTTON_ROW.test(l)))
	) {
		return reading("waiting", "generic.confirm-menu", question());
	}
	if (findLine(tail, KEY_BUTTONS)) {
		return reading("waiting", "generic.confirm-keys", question());
	}

	if (findLine(tail.slice(-6), INTERRUPT_HINT)) {
		return reading("working", "generic.interrupt-hint");
	}

	// An input prompt framed by a rule, with the cursor parked in it. (A
	// line-oriented CLI leaves the submitted prompt on screen while it works,
	// but the cursor has moved on.)
	const row = frame.cursorRow;
	const lines = frame.lines;
	if (
		row >= lastContentRow(frame) - 6 &&
		PROMPT.test(lines[row] ?? "") &&
		(ruleAbove(lines, row) || RULE.test(lines[row + 1] ?? ""))
	) {
		// Some TUIs keep the input box during a turn and show the spinner as
		// the last transcript line above it, however far up that is.
		let above = row - 1;
		while (above >= 0 && !RULE.test(lines[above]) && lines[above].trim() !== "")
			above--;
		if (above >= 0 && RULE.test(lines[above])) above--;
		while (above >= 0 && lines[above].trim() === "") above--;
		if (above >= 0 && INTERRUPT_HINT.test(lines[above])) {
			return reading("working", "generic.interrupt-hint");
		}
		return reading("done", "generic.idle-prompt");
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
