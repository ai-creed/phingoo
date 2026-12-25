import { bottomLines } from "../screen-frame.js";
import type { AgentAdapter, ScreenFrame, ScreenReading } from "../types.js";
import { DEFAULT_SETTLE, UNKNOWN, findLine, reading, unbox } from "./shared.js";

// Claude Code draws, bottom-up: mode footer, input box (between two rules),
// then EITHER a spinner line ("✻ Cooking… (12s · esc to interrupt)") while a
// turn runs OR a dialog (permission, question, trust, plan approval) that
// replaces the input box. Everything above is transcript and is ignored.
const SPINNER = /\besc to interrupt\b/i;
const DIALOG_HINT =
	/\b(?:enter to (?:confirm|select|continue|submit)|esc to cancel|press enter to continue|tab to (?:amend|add))\b/i;
const NUMBERED_CHOICE = /^\s*[│┃]?\s*(?:[❯›>]\s*)?\d+\.\s+\S/;
const MENU_CURSOR = /^\s*[│┃]?\s*[❯›]\s+\S/;
const QUESTION =
	/(?:Do you want to [^?]*\?|Would you like to [^?]*\?|Trust this folder\?|Do you trust[^?]*\?|[^.!]{3,}\?)\s*$/;
const INPUT_PROMPT = /^\s*[│┃]?\s*[>❯]\s*(?:\S.*)?$/;
const RULE_LINE = /^\s*[─━╭╰╮╯]{8,}/;
const API_ERROR =
	/^\s*[⎿●⏺]?\s*(?:API Error\b|Credit balance is too low|Invalid API key|.*\busage limit reached\b)/i;

export function readClaudeScreen(frame: ScreenFrame): ScreenReading {
	const tail = bottomLines(frame, 24);
	if (tail.length === 0) return UNKNOWN;

	// A dialog owns the bottom of the screen: a menu cursor plus a confirm
	// hint, or numbered choices under a question.
	const hasCursor = tail.some((l) => MENU_CURSOR.test(l));
	const hint = findLine(tail.slice(-4), DIALOG_HINT);
	const choices = tail.filter((l) => NUMBERED_CHOICE.test(l)).length;
	const spinner = findLine(tail.slice(-8), SPINNER);
	if (!spinner && ((hasCursor && hint) || (hasCursor && choices >= 2))) {
		const question = [...tail].reverse().map(unbox).find((l) => QUESTION.test(l));
		return reading("waiting", "claude.dialog", question ?? null);
	}
	if (!spinner && hint && /press enter to continue/i.test(hint)) {
		return reading("waiting", "claude.press-enter", hint);
	}
	if (spinner) return reading("working", "claude.spinner");

	// Idle: the input box is on screen and no spinner is.
	const boxed = tail.slice(-8);
	const hasPrompt = boxed.some((l) => INPUT_PROMPT.test(l));
	const hasRule = boxed.some((l) => RULE_LINE.test(l));
	if (hasPrompt && hasRule) {
		const err = findLine(tail, API_ERROR);
		if (err) return reading("failed", "claude.api-error", unbox(err));
		return reading("done", "claude.idle-prompt");
	}
	return UNKNOWN;
}

export const claudeAdapter: AgentAdapter = {
	id: "claude",
	label: "Claude Code",
	binaries: ["claude", "claude-code"],
	titlePattern: /\bclaude\b(?!-\d)/i,
	settle: DEFAULT_SETTLE,
	readScreen: readClaudeScreen,
};
