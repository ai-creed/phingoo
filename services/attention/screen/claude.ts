import type { ScreenFrame, ScreenReader, ScreenReading } from "../types.js";
import { lastContentRow, reading, UNKNOWN } from "./lines.js";

// Claude Code screen reader, calibrated on recordings of 2.1.118, 2.1.217,
// 2.1.301 and 2.1.352.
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
// The last line of its screen, one space in. A reply is indented by two or more
// and a program's own output starts in column 0.
const PRESS_ENTER = /^ press enter to (?:continue|retry)[ .…]*$/i;
const TRANSCRIPT_BULLET = /^[●⏺]\s/;
const CURSOR_OPTION = /^\s*[❯>›]\s+\S/;
/** Its indent, its mark, a tick for the present choice, and its number. */
const OPTION = /^(\s*)([❯>›](?:\s+|(?=\d)))?(?:✔\s+)?(\d+\.\s+)?(?=\S)/u;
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
// It starts in column 0. Draft and transcript lines are indented, which tells
// them apart even when too little of the input box is visible to find it.
const RESUME_HINT =
	/^claude\b[^\n]{0,160}--resume [0-9a-f]{8}-[0-9a-f-]{27}\s*$/i;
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
// The agent's own permission, question and plan forms.
const AGENT_FORM =
	/\bDo you want\b|\bWould you like to proceed\b|\bType something\b|\bChat about this\b|requires approval/i;
// Its other blocking screens: folder trust, security notes, onboarding theme.
const STARTUP_REQUEST =
	/\btrust (?:this folder|the files)\b|\bone you trust\b|Security notes:|Choose the text style/i;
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

type Cursor = { row: number; col: number };

function findInputBox(
	lines: readonly string[],
	end: number,
	cursorRow: number | null,
): Chrome {
	for (let i = end; i >= 1; i--) {
		if (!PROMPT.test(lines[i]) || !RULE.test(lines[i - 1])) continue;
		let bottom = i + 1;
		while (bottom <= end && !RULE.test(lines[bottom])) bottom++;
		if (bottom > end) bottom = -1;
		const box = { prompt: i, top: i - 1, bottom };
		// A draft with the cursor in it is the box, however tall. Its further
		// lines are indented, unlike what a shell prints under its own prompt.
		if (
			cursorRow !== null &&
			cursorRow >= i &&
			cursorRow < bottom &&
			lines.slice(i + 1, bottom).every((l) => /^(?: {2}|\s*$)/.test(l))
		) {
			return box;
		}
		// Else it sits near the bottom; a slash-command menu or the shortcuts
		// panel can hang up to ~20 rows below it.
		if (i < end - 30) continue;
		// Multi-line drafts: the closing rule follows within a few rows.
		if (bottom > 0 && bottom <= i + 12) return box;
		// A box whose closing rule is cut off by a short terminal.
		if (i >= end - 1) return box;
	}
	return NO_BOX;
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

const indentOf = (line: string) => line.search(/\S|$/);

/**
 * A line as an option: the columns of its mark, or -1, of its text and of what
 * follows its number, and that number, or NaN.
 */
function optionAt(line: string) {
	const [all, indent, mark, number = ""] = OPTION.exec(line) ?? ["", ""];
	return {
		mark: mark === undefined ? -1 : indent.length,
		text: all.length - number.length,
		label: all.length,
		number: Number.parseInt(number, 10),
	};
}

/**
 * The numbered option that a form's marked `Submit` or `Next` at `row` belongs
 * to: it has no number and stands in line with the labels above it.
 */
function optionAbove(
	lines: readonly string[],
	row: number,
	floor: number,
): number | null {
	const { mark, text, number } = optionAt(lines[row]);
	if (mark < 0 || !Number.isNaN(number)) return null;
	const isBetween = (l: string) => !l.trim() || optionAt(l).text >= text;
	let i = row - 1;
	while (i > floor && isBetween(lines[i])) i--;
	const option = optionAt(i < floor ? "" : lines[i]);
	return option.number > 0 && option.label === text && option.text > mark
		? i
		: null;
}

type OptionList = {
	/** Row of the selected option, the one with the mark. */
	row: number;
	/** Column of its mark. */
	mark: number;
	/** Column that the options' texts share. */
	text: number;
	first: number;
	last: number;
	isNumbered: boolean;
	/** Whether options follow the selected one. */
	goesOn: boolean;
	/** Whether the selected option is the only one on the screen. */
	isOne: boolean;
};

/**
 * The options around `row`. Their texts share a column, their numbers follow
 * each other, and only blank lines, a rule and what stands further in come
 * between them. One of them has the mark.
 */
function optionsAround(
	lines: readonly string[],
	row: number,
	floor: number,
	end: number,
): OptionList | null {
	const above = optionAbove(lines, row, floor);
	const own = optionAt(lines[above ?? row]);
	const rows = [above ?? row];
	for (const step of [-1, 1]) {
		// Stays NaN for options without numbers.
		let wanted = own.number + step;
		for (let i = rows[0] + step; i >= floor && i <= end; i += step) {
			if (lines[i].trim() === "" || RULE_LINE.test(lines[i])) continue;
			const { text, number } = optionAt(lines[i]);
			if (text > own.text) continue;
			if (text === own.text && Object.is(number, wanted)) {
				rows.push(i);
				wanted += step;
				continue;
			}
			// A terminal that is resized breaks an option's line in two or shifts
			// it, and what it leaves can start anywhere. The next number tells.
			const next = optionAt(lines[i + step] ?? "");
			if (next.text !== own.text) break;
			if (next.number === wanted + step) wanted = next.number;
			if (next.number !== wanted) break;
		}
	}
	const marks = rows.filter((i) => optionAt(lines[i]).mark >= 0);
	if (above !== null) marks.push(row);
	if (marks.length !== 1) return null;
	const last = Math.max(...rows);
	return {
		row: marks[0],
		mark: optionAt(lines[marks[0]]).mark,
		text: own.text,
		first: Math.min(...rows),
		last,
		isNumbered: !Number.isNaN(own.number),
		goesOn: last > marks[0],
		isOne: rows.length === 1,
	};
}

/**
 * What stands above `row`: a reply's bullet, or the full-width rule in column 0
 * that Claude draws between a dialog and the transcript. A reply above the line
 * that a Claude printed as it quit owns nothing below it.
 */
function ownerOf(
	lines: readonly string[],
	row: number,
	floor: number,
): "reply" | "dialog" | null {
	for (let i = row - 1; i >= floor; i--) {
		if (RESUME_HINT.test(lines[i])) return null;
		if (TRANSCRIPT_BULLET.test(lines[i])) return "reply";
		if (/^\S/.test(lines[i]) && RULE_LINE.test(lines[i])) {
			const isBox = i + 1 < row && PROMPT.test(lines[i + 1]);
			return isBox ? null : "dialog";
		}
	}
	return null;
}

/**
 * The live dialog at the bottom of the screen, if there is one. The cursor is on
 * the selected option of its list: on the mark, where Claude parks it, or in the
 * text. Below the list stands the key hint, in line with the mark. Without that
 * hint two or more numbered options are a list too, unless the selected one can be
 * a prompt below a quoted list, with the number that comes next. It is none with
 * the cursor right on the mark, with another option below it, or with a further
 * line of the dialog in line with it. Without numbers it can be a panel that the
 * user opened. Marks elsewhere say nothing.
 *
 * How far in the mark stands says what else the list could be:
 * - in column 0 a draft, whose further lines are indented, so there a number below
 *   counts only under a dialog's own rule;
 * - one space in no text of Claude's;
 * - further in a quotation, unless a dialog's rule is above it, or the cursor is
 *   right on the mark and no other text stands below.
 */
function findDialog(
	lines: readonly string[],
	floor: number,
	end: number,
	cursor: Cursor | null,
): "press-enter" | "onboarding" | "options" | null {
	const cursorLine = cursor === null ? "" : (lines[cursor.row] ?? "");
	const onOption = optionAt(cursorLine).mark >= 0;
	if (!onOption && cursorLine.trim() !== "" && !DIALOG_HINT.test(cursorLine)) {
		return null;
	}
	const top = Math.max(floor, end - 29);
	let row = cursor !== null && onOption ? cursor.row : end;
	while (!onOption && row > top && !CURSOR_OPTION.test(lines[row])) row--;
	const list = optionsAround(lines, row, floor, end);
	const isSelected =
		cursor === null || (cursor.row === list?.row && cursor.col >= list.mark);
	const owner = list && ownerOf(lines, list.first, floor);
	if (list && isSelected && owner !== "reply") {
		const { mark, text, last, isNumbered, goesOn, isOne } = list;
		const inLine = (l: string) => indentOf(l) === mark;
		const rest = lines.slice(last + 1, end + 1);
		const below = rest.filter((l) => l.trim());
		const hint = below.findIndex((l) => inLine(l) && DIALOG_HINT.test(l));
		const heading = lines.slice(top, list.first).filter(inLine);
		const onboarding =
			!isOne &&
			heading.some((l) => THEME_PICKER.test(l)) &&
			heading.some((l) => ONBOARDING.test(l));
		const isRuled = owner === "dialog";
		const isParked =
			cursor?.col === mark &&
			below.every(
				(l, i) =>
					indentOf(l) >= mark ||
					hasSpinner([l]) ||
					(RULE_LINE.test(l) && i === below.length - 1),
			);
		// Text that a prompt wraps has no blank line above it.
		const gap = rest.findIndex((l) => !l.trim());
		const isFramed =
			gap >= 0 &&
			rest.slice(gap).some((l) => l.trim() && inLine(l) && !RULE_LINE.test(l));
		const isWhole = isOne
			? hint >= 0 && below.slice(0, hint).every((l) => indentOf(l) > text)
			: hint >= 0 ||
				(mark > 0 && onboarding) ||
				(isNumbered &&
					(isParked || isFramed || (goesOn && (mark > 0 || isRuled))));
		const isPlaced = cursor
			? mark < 2 || isRuled || isParked
			: mark === 1 &&
				(isRuled || onboarding) &&
				below.every((l) => DIALOG_HINT.test(l));
		if (isWhole && isPlaced) return onboarding ? "onboarding" : "options";
	}
	return !onOption &&
		PRESS_ENTER.test(lines[end]) &&
		ownerOf(lines, end, floor) !== "reply"
		? "press-enter"
		: null;
}

/**
 * What lies from the last full-width rule above the selected option down to
 * the last content row. Without a cursor position, the last rule on screen.
 */
function dialogRegion(
	lines: readonly string[],
	cursorRow: number,
	end: number,
): { from: number; floor: number; region: string[] } {
	let from = cursorRow > 0 ? Math.min(cursorRow, end) : end;
	// Settings-like panels can be taller than a dialog.
	const floor = Math.max(0, from - 60);
	while (from > floor && !RULE_LINE.test(lines[from])) from--;
	const region = lines.slice(from, end + 1).filter((l) => l.trim() !== "");
	return { from, floor, region };
}

/**
 * A user-opened menu is known by its title (first lines of the dialog
 * region), or it is the theme picker outside onboarding.
 */
function isUserMenu(
	lines: readonly string[],
	cursorRow: number,
	end: number,
): boolean {
	const { from, floor, region } = dialogRegion(lines, cursorRow, end);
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

/** A pop-up says nothing of its own: read what it covers. */
function readBehindPopup(lines: readonly string[], end: number): ScreenReading {
	const start = Math.max(0, end - 29);
	let popupRow = start;
	for (let i = end; i >= start; i--) {
		if (POPUP.test(lines[i])) {
			popupRow = i;
			break;
		}
	}
	// The live spinner line is drawn right above the pop-up or, in some
	// versions, under it; a running tool call above it says "Running…".
	const behind = above(lines, popupRow, 3);
	const under = lines.slice(Math.max(popupRow, end - 2), end + 1);
	if (
		hasSpinner(behind) ||
		hasSpinner(under) ||
		behind.slice(0, 2).some((l) => RUNNING_TOOL.test(l))
	) {
		return reading("working", "claude.spinner-behind-popup");
	}
	// The pop-up can cover a permission dialog: the tool call above it is
	// then still marked as waiting for approval.
	if (behind.slice(0, 2).some((l) => PENDING_TOOL.test(l))) {
		return reading("waiting", "claude.permission-behind-popup");
	}
	return reading("unknown", "claude.popup");
}

/**
 * True when the resume hint Claude prints as it quits is the last word on the
 * screen. Above a live input box or dialog it is left over from an earlier run;
 * inside the box it is part of the user's draft.
 */
function hasQuit(
	lines: readonly string[],
	end: number,
	box: Chrome,
	cursor: Cursor | null,
): boolean {
	let hint = end;
	const floor = Math.max(0, end - 12);
	while (hint >= floor && !RESUME_HINT.test(lines[hint])) hint--;
	if (hint < floor) return false;
	if (hint <= Math.max(box.bottom, box.prompt)) return false;
	return findDialog(lines, hint + 1, end, cursor) === null;
}

function readClaudeScreen(frame: ScreenFrame): ScreenReading {
	const end = lastContentRow(frame);
	if (end < 0) return UNKNOWN;
	const lines = frame.lines;
	const hasCursor = frame.cursorRow > 0 || frame.cursorCol > 0;
	// The first cell is also where the cursor is when its position is not known,
	// unless the selected option of a tall dialog has scrolled up to it.
	const cursor =
		hasCursor || /^[❯>›]/.test(lines[0])
			? { row: frame.cursorRow, col: frame.cursorCol }
			: null;
	const found = findInputBox(lines, end, hasCursor ? frame.cursorRow : null);
	// Claude Code draws inline, so after it quits its last frame (input box
	// included) stays on screen above the shell prompt. That frame says
	// nothing about any agent: Claude prints how to resume as it leaves.
	if (hasQuit(lines, end, found, cursor)) {
		return reading("exited", "claude.exited");
	}
	// A live Claude Code keeps the terminal cursor inside its input box (on
	// every recorded frame). With the cursor on a line under the box, that
	// box is not the live one: a dialog is up below it (cursor on the
	// selected option), or the frame is dead and a shell prompt, which
	// starts in column 0 unlike Claude's indented footer, sits under it.
	const cursorLine = hasCursor ? (lines[frame.cursorRow] ?? "") : "";
	const boxEnd = Math.max(found.bottom, found.prompt);
	const underBox = found.prompt >= 0 && frame.cursorRow > boxEnd;
	if (underBox && /^\S/.test(cursorLine) && !CURSOR_OPTION.test(cursorLine)) {
		return reading("exited", "claude.exited");
	}
	// However much a shell has printed since, a box above the resume hint is one
	// that Claude left. A cursor on an empty line says nothing about that.
	const quitBelow =
		found.prompt >= 0 &&
		lines.slice(boxEnd + 1, end + 1).some((l) => RESUME_HINT.test(l));
	const box =
		quitBelow || (underBox && CURSOR_OPTION.test(cursorLine)) ? NO_BOX : found;

	if (box.prompt < 0) {
		// No input box: a dialog owns the bottom of the screen, or the CLI is
		// still starting / has exited.
		const floor = quitBelow ? boxEnd + 1 : 0;
		const dialog = findDialog(lines, floor, end, cursor);
		if (dialog) {
			const tail = lines.slice(Math.max(floor, end - 29), end + 1);
			if (tail.some((l) => POPUP.test(l))) return readBehindPopup(lines, end);
			if (isUserMenu(lines, frame.cursorRow, end)) {
				return reading("unknown", "claude.user-menu");
			}
			if (dialog === "press-enter") {
				return reading("waiting", "claude.press-enter");
			}
			const { region } = dialogRegion(lines, frame.cursorRow, end);
			return dialog === "onboarding" ||
				region.some((l) => AGENT_FORM.test(l) || STARTUP_REQUEST.test(l))
				? reading("waiting", "claude.dialog")
				: reading("menu", "claude.unidentified-dialog");
		}
		// A panel the user opened that has no options to choose (/help).
		if (isUserMenu(lines, 0, end)) {
			return reading("unknown", "claude.user-menu");
		}
		// A turn can run with the box hidden for an instant (compaction,
		// redraw): trust an explicit interrupt hint on the last lines.
		if (hasSpinner(lines.slice(Math.max(0, end - 2), end + 1))) {
			return reading("working", "claude.spinner");
		}
		return UNKNOWN;
	}

	const live = readBox(lines, box, end);
	// A shell can prompt with `❯ ` under a rule, but it closes no box around
	// the cursor.
	const whole = hasCursor
		? frame.cursorRow >= box.prompt && frame.cursorRow < box.bottom
		: box.bottom >= 0;
	return whole ? live : { ...live, shellLike: true };
}

/** What the input box's surroundings say of the turn. */
function readBox(
	lines: readonly string[],
	box: Chrome,
	end: number,
): ScreenReading {
	// A turn is running when the footer under the box says so, or the live
	// spinner line sits right above the box.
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
		return reading("failed", "claude.api-error");
	}
	return reading("idle", "claude.idle-prompt");
}

export const claudeReader: ScreenReader = {
	provider: "claude",
	// While a turn runs, the recorded screens never read as the idle prompt for
	// longer than 0.3 s (just after a prompt is submitted), hence idle's 400.
	settle: { working: 0, waiting: 250, idle: 400, failed: 500 },
	read: readClaudeScreen,
};
