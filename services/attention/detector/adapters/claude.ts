import { lastContentRow } from "../screen-frame.js";
import type { AgentAdapter, ScreenFrame, ScreenReading } from "../types.js";
import { DEFAULT_SETTLE, UNKNOWN, reading, unbox } from "./shared.js";

// Claude Code screen reader, calibrated on real recordings of 2.1.118,
// 2.1.217, 2.1.301 and 2.1.352 (benchmarks/attention/corpus/claude; the
// screens in tests/fixtures/attention/claude are cut from them).
//
// What Claude Code draws, bottom-up:
//
//   footer      "⏵⏵ accept edits on (shift+tab to cycle) · esc to interrupt"
//   ─────────── rule
//   ❯ input     the prompt line(s); may hold a draft or a ghost suggestion
//   ─────────── rule
//   live line   "✽ Crafting… (6s · ↓ 777 tokens)" while a turn runs
//   transcript  everything above; may quote anything, so it is only ever
//               read to classify the LAST block (an API error) when idle.
//
// A dialog (permission, question form, plan approval, trust, onboarding)
// REPLACES the input box: no prompt line directly under a rule, a menu
// cursor on an option instead, usually with a key hint on the last line.
// Terminals without Unicode (TERM=linux) get `>` for `❯`.

// The input box is drawn from column 0. Transcript text is indented, so a
// "rule / ❯ line / rule" block quoted in an answer is not the box.
const RULE = /^[─━▔╭╰][─━▔╮╯ ]{7,}/;
const PROMPT = /^[│┃]?\s?[❯>](?:\s|$)/;
const INTERRUPT_HINT = /\besc to interrupt\b/i;
// "✽ Crafting… (6s · ↓ 777 tokens · thinking)", "* Forming… (1s)",
// "· Compacting conversation… (12s · esc to interrupt)". A finished turn
// prints "✻ Baked for 2s" instead: no ellipsis, no parenthesis.
const SPINNER = /^[·✢✳✶✻✽*∗+]\s\S[^…]{0,60}…(?:\s*\(.*)?$/u;
const BACKGROUND_WAIT = /^\S\sWaiting for \d+ background agents? to finish/u;
const SPINNER_HINTED = /^[·✢✳✶✻✽*∗+]\s\S.*\besc to interrupt\b/iu;
const DIALOG_HINT =
	/\b(?:esc to (?:cancel|exit|go back)|enter to (?:confirm|select|continue|submit)|press enter to (?:continue|retry)|tab to amend)\b/i;
const CURSOR_OPTION = /^\s*[❯>›]\s+\S/;
const NUMBERED_OPTION = /^\s*(?:[❯>›]\s*)?\d+\.\s+\S/;
const CURSOR_NUMBERED = /^\s*[❯>›]\s*\d+\.\s+\S/;
const QUESTION = /\?\s*$/;
// First-run theme picker: on a short terminal its key hint is cut off, so
// it is recognised by its heading and the menu cursor.
const ONBOARDING = /^\s*Let's get started\.?\s*$/i;
const THEME_PICKER =
	/Choose the text style that looks best with your terminal/i;
// Pop-ups Claude Code raises by itself. They take the keyboard but the
// agent is not waiting on them: a turn keeps running underneath.
const POPUP = /\bplugin recommendation\b/i;
// Printed by Claude Code as it quits, under its last frame.
// ("claude --resume <id>", newer: "claude --model … --resume <id>").
const RESUME_HINT =
	/^\s*claude\b[^\n]{0,160}--resume [0-9a-f]{8}-[0-9a-f-]{27}\s*$/i;
const RUNNING_TOOL = /^\s*⎿\s+Running…\s*$/u;
// Pickers the USER opened with a slash command (/model, ...). They look like
// dialogs, but the agent is idle and nobody is being asked anything.
const USER_MENU: readonly RegExp[] = [
	/^\s*Select model\s*$/i,
	/^\s*Switch between Claude models\b/i,
	/^\s*Settings\s+Status\s+Config\b/i,
	/^\s*Help\s+General\s+Commands\b/i,
	/^\s*Memory\s*$/i,
	// Tabbed panels (/config, /help, /plugin, …): a row of three or more
	// capitalised tab names. The agent's own forms have no such row.
	/^\s*[A-Z][A-Za-z]+(?:\s{2,}[A-Z][A-Za-z]+(?: [a-z]+)?){2,}\s*$/,
];
const SLASH_ECHO = /^[❯>]\s\/[a-z][\w:-]*\s*$/i;
const AGENT_FORM =
	/\bDo you want\b|\bWould you like to proceed\b|\bType something\b|\bChat about this\b|requires approval/i;
const RULE_LINE = /^\s*[─━▔]{12,}/u;
const PENDING_TOOL = /^\s*⎿\s+Waiting…\s*$/u;
const API_ERROR =
	/^(?:API Error\b|There's an issue with the selected model|Credit balance is too low|Invalid API key|Not logged in\b|Please run \/login|OAuth token (?:has expired|revoked)|Claude (?:AI )?usage limit reached|You've (?:hit|reached) your (?:usage |session |weekly )?limit|Request timed out|Connection error|Unable to connect to (?:the )?(?:Anthropic|API)|Repeated (?:529|server) (?:Overloaded )?errors|Prompt is too long)/i;
const TURN_MARKER = /^\s*\S\s\S+ for \d[\dhms ]*(?:\s·.*)?$/u;

type Chrome = {
	/** Row of the prompt line of the input box, or -1 when there is none. */
	prompt: number;
	/** Row of the rule above the input box (or above the dialog), or -1. */
	top: number;
	/** Row of the rule closing the input box, or -1. */
	bottom: number;
};

const NO_BOX: Chrome = { prompt: -1, top: -1, bottom: -1 };

function findInputBox(lines: readonly string[], end: number): Chrome {
	// The box sits near the bottom; a slash-command menu or the shortcuts
	// panel can hang up to ~20 rows below it.
	const from = Math.max(1, end - 30);
	for (let i = end; i >= from; i--) {
		if (!PROMPT.test(lines[i]) || !RULE.test(lines[i - 1])) continue;
		// Multi-line drafts: the closing rule follows within a few rows.
		for (let j = i + 1; j <= Math.min(end, i + 12); j++) {
			if (RULE.test(lines[j])) return { prompt: i, top: i - 1, bottom: j };
		}
		// A box whose closing rule is cut off by a short terminal.
		if (i >= end - 1) return { prompt: i, top: i - 1, bottom: -1 };
	}
	return { prompt: -1, top: -1, bottom: -1 };
}

/** Non-empty lines directly above `row`, nearest first, up to `count`. */
function above(lines: readonly string[], row: number, count: number): string[] {
	const out: string[] = [];
	for (let i = row - 1; i >= 0 && out.length < count; i--) {
		if (lines[i].trim() !== "") out.push(lines[i]);
	}
	return out;
}

/**
 * The live spinner line starts in column 0. Transcript text is indented, so
 * a quoted "✻ Thinking… (esc to interrupt)" in the agent's answer or in
 * tool output is not a spinner.
 */
function hasSpinner(nearest: readonly string[]): boolean {
	return nearest.some((l) => SPINNER.test(l) || SPINNER_HINTED.test(l));
}

/**
 * The first line of the last transcript block above the input box, skipping
 * the right-aligned status notes and the "✻ Baked for 2s" turn marker.
 */
function lastBlockHead(lines: readonly string[], top: number): string | null {
	let i = top - 1;
	const skip = (l: string) =>
		l.trim() === "" || /^\s{20,}\S/.test(l) || TURN_MARKER.test(l);
	while (i >= 0 && skip(lines[i])) i--;
	if (i < 0) return null;
	let head = i;
	while (head > 0 && lines[head - 1].trim() !== "") head--;
	return lines[head].replace(/^\s*[●⏺∷⎿*·]\s*/u, "").trim();
}

/**
 * `cursorLine` is the line the terminal cursor is on, or null when the frame
 * carries no cursor position. On every recorded live dialog (all versions
 * and TERM values) Claude Code parks the terminal cursor on the selected
 * option, so menu-like text that merely sits in the transcript, in tool
 * output or in a dead frame is not a dialog. (A cursor resting on another
 * option, on the dialog's key-hint line or on an empty line is tolerated.)
 */
function readDialog(
	tail: readonly string[],
	cursorLine: string | null,
): ScreenReading | null {
	const hint = tail.slice(-3).find((l) => DIALOG_HINT.test(l)) ?? null;
	const cursor = tail.some((l) => CURSOR_OPTION.test(l));
	const numbered = tail.filter((l) => NUMBERED_OPTION.test(l)).length;
	const cursorNumbered = tail.some((l) => CURSOR_NUMBERED.test(l));
	if (hint && /press enter to (?:continue|retry)/i.test(hint) && !cursor) {
		return reading("waiting", "claude.press-enter", unbox(hint));
	}
	if (
		cursor &&
		tail.some((l) => THEME_PICKER.test(l)) &&
		tail.some((l) => ONBOARDING.test(l))
	) {
		return reading("waiting", "claude.dialog", "Choose the text style");
	}
	if (!((hint && cursor) || (cursorNumbered && numbered >= 2))) return null;
	if (
		cursorLine !== null &&
		cursorLine.trim() !== "" &&
		!CURSOR_OPTION.test(cursorLine) &&
		!NUMBERED_OPTION.test(cursorLine) &&
		!DIALOG_HINT.test(cursorLine)
	) {
		return null;
	}
	const question =
		[...tail]
			.reverse()
			.map(unbox)
			.find((l) => QUESTION.test(l) && !NUMBERED_OPTION.test(l)) ?? null;
	return reading("waiting", "claude.dialog", question);
}

/**
 * The dialog region is what lies under the last full-width rule above the
 * selected option. A user-opened menu is known by its title there (first
 * lines of the region), or it is the theme picker outside onboarding.
 */
function isUserMenu(
	lines: readonly string[],
	cursorRow: number,
	end: number,
): boolean {
	let from = cursorRow > 0 ? Math.min(cursorRow, end) : end;
	// Settings-like panels can be taller than a dialog.
	const floor = Math.max(0, from - 60);
	while (from > floor && !RULE_LINE.test(lines[from])) from--;
	const region = lines.slice(from, end + 1).filter((l) => l.trim() !== "");
	if (region.slice(0, 4).some((l) => USER_MENU.some((re) => re.test(l)))) {
		return true;
	}
	// A menu drawn right under the echo of a slash command the user typed
	// ("❯ /release-notes") is that command's own picker. A turn the command
	// started would have printed something in between; the agent's own
	// forms are excluded all the same.
	if (
		RULE_LINE.test(lines[from] ?? "") &&
		above(lines, from, 1).some((l) => SLASH_ECHO.test(l)) &&
		!region.some((l) => AGENT_FORM.test(l))
	) {
		return true;
	}
	return (
		region.some((l) => THEME_PICKER.test(l)) &&
		!lines.slice(floor, end + 1).some((l) => ONBOARDING.test(l))
	);
}

export function readClaudeScreen(frame: ScreenFrame): ScreenReading {
	const end = lastContentRow(frame);
	if (end < 0) return UNKNOWN;
	const lines = frame.lines;
	// Claude Code draws inline, so after it quits its last frame (input box
	// included) stays on screen above the shell prompt. That frame says
	// nothing about any agent: Claude prints how to resume as it leaves.
	if (
		lines.slice(Math.max(0, end - 12), end + 1).some((l) => RESUME_HINT.test(l))
	) {
		return reading("unknown", "claude.exited");
	}
	const found = findInputBox(lines, end);
	// A live Claude Code keeps the terminal cursor inside its input box (on
	// every recorded frame). With the cursor on a line under the box, that
	// box is not the live one: a dialog is up below it (cursor on the
	// selected option), or the frame is dead and a shell prompt, which
	// starts in column 0 unlike Claude's indented footer, sits under it.
	const hasCursor = frame.cursorRow > 0 || frame.cursorCol > 0;
	const cursorLine = hasCursor ? (lines[frame.cursorRow] ?? "") : "";
	const underBox =
		found.prompt >= 0 && frame.cursorRow > Math.max(found.bottom, found.prompt);
	if (underBox && /^\S/.test(cursorLine) && !CURSOR_OPTION.test(cursorLine)) {
		return reading("unknown", "claude.exited");
	}
	const box = underBox && CURSOR_OPTION.test(cursorLine) ? NO_BOX : found;

	if (box.prompt < 0) {
		// No input box: a dialog owns the bottom of the screen, or the CLI is
		// still starting / has exited.
		const tail = lines.slice(Math.max(0, end - 29), end + 1);
		const dialog = readDialog(
			tail,
			hasCursor ? (lines[frame.cursorRow] ?? "") : null,
		);
		if (dialog) {
			if (tail.some((l) => POPUP.test(l))) {
				const start = Math.max(0, end - 29);
				let popupRow = start;
				for (let i = end; i >= start; i--) {
					if (POPUP.test(lines[i])) {
						popupRow = i;
						break;
					}
				}
				// The live spinner line is drawn right above the pop-up or,
				// in some versions, under it; a running tool call above it
				// says "Running…".
				const behind = above(lines, popupRow, 3);
				const under = lines.slice(Math.max(popupRow, end - 2), end + 1);
				if (
					hasSpinner(behind) ||
					hasSpinner(under) ||
					behind.slice(0, 2).some((l) => RUNNING_TOOL.test(l))
				) {
					return reading("working", "claude.spinner-behind-popup");
				}
				// The pop-up can cover a permission dialog: the tool call
				// above it is then still marked as waiting for approval.
				if (behind.slice(0, 2).some((l) => PENDING_TOOL.test(l))) {
					return reading("waiting", "claude.permission-behind-popup");
				}
				return reading("done", "claude.popup", dialog.detail);
			}
			if (isUserMenu(lines, frame.cursorRow, end)) {
				return reading("done", "claude.user-menu");
			}
			return dialog;
		}
		// A turn can run with the box hidden for an instant (compaction,
		// redraw): trust an explicit interrupt hint on the last lines.
		// A panel the user opened that has no options to choose (/help).
		if (isUserMenu(lines, 0, end)) {
			return reading("done", "claude.user-menu");
		}
		if (hasSpinner(lines.slice(Math.max(0, end - 2), end + 1))) {
			return reading("working", "claude.spinner");
		}
		return UNKNOWN;
	}

	// Input box on screen. A turn is running when the footer under the box
	// says so, or the live spinner line sits right above the box.
	const footer = box.bottom >= 0 ? lines.slice(box.bottom + 1, end + 1) : [];
	if (footer.some((l) => INTERRUPT_HINT.test(l))) {
		return reading("working", "claude.spinner");
	}
	const nearest = above(lines, box.top, 3);
	if (hasSpinner(nearest)) {
		return reading("working", "claude.spinner");
	}
	// The main turn has stopped but a background agent is still running;
	// Claude resumes by itself when it finishes.
	if (nearest.some((l) => BACKGROUND_WAIT.test(l))) {
		return reading("working", "claude.background-agent");
	}
	const head = lastBlockHead(lines, box.top);
	if (head && API_ERROR.test(head)) {
		return reading("failed", "claude.api-error", head.slice(0, 200));
	}
	return reading("done", "claude.idle-prompt");
}

export const claudeAdapter: AgentAdapter = {
	id: "claude",
	label: "Claude Code",
	binaries: ["claude", "claude-code"],
	titlePattern: /\bclaude\b(?!-\d)/i,
	// Measured on the recorded corpus: while a turn runs, Claude Code's screen
	// never reads as the idle prompt except for <= 0.3 s right after a prompt
	// is submitted (before the spinner is drawn), so `done` needs far less
	// than the default 900 ms to be safe.
	settle: { ...DEFAULT_SETTLE, done: 400 },
	// An idle Claude Code cannot raise a dialog: every recorded agent
	// question follows a visible spinner. A dialog that appears straight
	// from the idle prompt is a menu the user opened (/model, /config, ...).
	waitingOnlyAfterWork: true,
	readScreen: readClaudeScreen,
};
