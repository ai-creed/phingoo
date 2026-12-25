import { lastContentRow } from "../screen-frame.js";
import type { AgentAdapter, ScreenFrame, ScreenReading } from "../types.js";
import { DEFAULT_SETTLE, UNKNOWN, reading } from "./shared.js";

// aider is line-oriented (prompt_toolkit), not a full-screen TUI: everything
// scrolls, and what it is doing is decided by the LAST line it printed.
//
//   "Run shell command? (Y)es/(N)o/(D)on't ask again [Yes]: "   question,
//       unanswered while nothing follows the colon
//   " ░█   Waiting for openai/gpt-4o"                            spinner
//   "─────────"  [files in chat]  "diff> "                        input prompt:
//       a rule, optionally the names of the files in the chat, the prompt
//
// After a prompt is submitted its line stays ("diff> fix the bug") and the
// cursor moves below it; while the user is still typing, the cursor is on
// the prompt line.
const CONFIRM_OPEN =
	/\((?:Y\)es\/\(N\)o|N\)o\/\(Y\)es)[^\n]*\[(?:Yes|No|All|Skip all)\]:\s*$/;
const SPINNER = /^\s*[░█▒▓]{2}\s+\S|^\s*[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s+\S/;
const PROMPT = /^(?:[a-z][a-z-]*(?: multi)?)?>(?: |$)/;
const RULE = /^─{10,}\s*$/;
const ERROR_LINE =
	/^(?:litellm\.\w*(?:Error|Exception)\b|[\w.]*(?:APIConnectionError|AuthenticationError|BadRequestError|RateLimitError|APIError|InternalServerError)\b)/;

/** Row of the rule that opens the prompt block ending at `promptRow`, or -1. */
function promptRule(lines: readonly string[], promptRow: number): number {
	// Up to a dozen "file in chat" lines may sit between rule and prompt.
	for (let i = promptRow - 1; i >= Math.max(0, promptRow - 14); i--) {
		if (RULE.test(lines[i])) return i;
		if (lines[i].trim() === "" || /\s{2,}\S/.test(lines[i].trim())) return -1;
	}
	return -1;
}

export function readAiderScreen(frame: ScreenFrame): ScreenReading {
	const end = lastContentRow(frame);
	if (end < 0) return UNKNOWN;
	const lines = frame.lines;
	const last = lines[end];

	if (CONFIRM_OPEN.test(last)) {
		const question = last.replace(/\s*\((?:Y\)es|N\)o).*$/, "").trim();
		const subject = end > 0 ? lines[end - 1].trim() : "";
		const about =
			subject && !/^WARNING:/.test(subject)
				? `${question} ${subject}`
				: question;
		return reading("waiting", "aider.confirm", about);
	}
	if (SPINNER.test(last)) return reading("working", "aider.spinner");

	if (PROMPT.test(last)) {
		const rule = promptRule(lines, end);
		if (rule >= 0 && frame.cursorRow <= end) {
			// Idle. What the turn above ended with: an API error is printed as
			// "litellm.<Kind>Error: …" right before the prompt block.
			for (let i = rule - 1; i >= Math.max(0, rule - 12); i--) {
				const line = lines[i].trim();
				if (line === "") continue;
				if (PROMPT.test(lines[i]) || RULE.test(lines[i])) break;
				if (ERROR_LINE.test(line)) {
					return reading("failed", "aider.turn-error", line);
				}
				if (/^Tokens: /.test(line)) break;
			}
			return reading("done", "aider.idle-prompt");
		}
		// A submitted prompt with nothing printed under it yet.
		if (frame.cursorRow > end) return reading("working", "aider.turn-output");
		return UNKNOWN;
	}

	// Anything else as the last line (streamed answer, tool output, an
	// answered question) while a submitted prompt is above it: mid-turn.
	for (let i = end - 1; i >= 0; i--) {
		if (PROMPT.test(lines[i]) && promptRule(lines, i) >= 0) {
			return reading("working", "aider.turn-output");
		}
	}
	return UNKNOWN;
}

export const aiderAdapter: AgentAdapter = {
	id: "aider",
	label: "aider",
	binaries: ["aider"],
	titlePattern: /^aider\b/i,
	// The input prompt is only printed once a turn is over (no flicker
	// between tool calls as in a redrawing TUI), so "done" can settle fast.
	settle: { ...DEFAULT_SETTLE, done: 300 },
	readScreen: readAiderScreen,
};
