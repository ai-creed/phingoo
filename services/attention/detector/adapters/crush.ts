import { lastContentRow } from "../screen-frame.js";
import type { AgentAdapter, ScreenFrame, ScreenReading } from "../types.js";
import { DEFAULT_SETTLE, UNKNOWN, reading, unbox } from "./shared.js";

// Crush is a full-screen TUI with the chat on the left, a sidebar on the
// right and one status line at the very bottom:
//   " ▼ NORMAL   esc cancel • tab focus chat • …"   while a turn runs
//   " ▼ NORMAL   tab focus chat • shift+tab mode • …"  when idle
//   " ERROR  unauthorized: …"                        right after a failure
// A pending decision is a box drawn over the MIDDLE of the screen
// ("Permission Required" with the buttons "Allow  Allow for Session  Deny")
// or, on first run, the "initialize this project?" page with "Yep!  Nope".
const BUSY = /\besc (?:press again to )?cancel\b/i;
const STATUS =
	/\b(?:tab (?:focus chat|change focus)|ctrl\+p commands|shift\+tab mode)\b/i;
const PERMISSION_TITLE = /│\s*Permission Required\b/;
const PERMISSION_BUTTONS = /│.*\bAllow\b\s+Allow for Session\s+Deny\b/;
const INIT_BUTTONS = /^\s*Yep!\s+Nope\s*$/;
const INIT_QUESTION = /^\s*Would you like to initialize[^?]*\?/;
const ERROR_LINE = /^\s{0,4}ERROR\s{1,3}(\S.*)$/;
const USER_LINE = /^\s?│\s\S/;
const TURN_FOOTER = /^\s*◇\s.+\bin\s+\d+(?:\.\d+)?\s*(?:ms|s|m|h)\b/;

function boxText(line: string): string {
	// Cut the dialog's own row out of a line that also shows chat/sidebar.
	const m = /│(.*?)(?:│|$)/.exec(line);
	return (m ? m[1] : line).trim();
}

export function readCrushScreen(frame: ScreenFrame): ScreenReading {
	const end = lastContentRow(frame);
	if (end < 0) return UNKNOWN;
	const lines = frame.lines;

	const title = lines.findIndex((l) => PERMISSION_TITLE.test(l));
	if (
		title >= 0 &&
		lines.slice(title).some((l) => PERMISSION_BUTTONS.test(l))
	) {
		const facts = lines
			.slice(title + 1, title + 8)
			.map(boxText)
			.filter((t) => /^(?:Tool|Desc|Path|File|Command|URL)\b/.test(t));
		return reading("waiting", "crush.permission", facts.join(" · ") || null);
	}
	const init = lines.findIndex((l) => INIT_BUTTONS.test(l));
	if (init >= 0 && lines.slice(0, init).some((l) => INIT_QUESTION.test(l))) {
		return reading(
			"waiting",
			"crush.init-dialog",
			"Would you like to initialize this project?",
		);
	}

	const status = lines[end];
	if (BUSY.test(status)) return reading("working", "crush.cancel-hint");
	const statusError = ERROR_LINE.exec(status);
	if (!STATUS.test(status) && !statusError) return UNKNOWN;

	// Idle. A turn that died on an error leaves "ERROR  <title>" as the last
	// thing in the chat column (nothing after it: no new prompt, no
	// "◇ model in 12s" footer of a finished turn).
	for (let i = end - 1; i >= 0; i--) {
		const chat = lines[i];
		if (USER_LINE.test(chat) || TURN_FOOTER.test(chat)) break;
		const m = ERROR_LINE.exec(chat);
		if (m) {
			const next = unbox(
				lines.slice(i + 1, i + 4).find((l) => l.trim() !== "") ?? "",
			);
			return reading(
				"failed",
				"crush.turn-error",
				`${m[1].trim()}${next ? `: ${next}` : ""}`.slice(0, 200),
			);
		}
	}
	if (statusError)
		return reading("failed", "crush.status-error", statusError[1].trim());
	return reading("done", "crush.idle-status");
}

export const crushAdapter: AgentAdapter = {
	id: "crush",
	label: "Crush",
	binaries: ["crush"],
	titlePattern: /^crush\b/i,
	settle: { ...DEFAULT_SETTLE, done: 300 },
	readScreen: readCrushScreen,
};
