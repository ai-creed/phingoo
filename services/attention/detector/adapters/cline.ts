import { lastContentRow } from "../screen-frame.js";
import type { AgentAdapter, ScreenFrame, ScreenReading } from "../types.js";
import { DEFAULT_SETTLE, UNKNOWN, reading } from "./shared.js";

// Cline CLI's TUI: transcript from the top, then at the bottom three status
// lines (model/cost, repository, auto-approve mode). Directly above them is
// EITHER the input box (a "❯" line between two rules) OR a permission panel
// ("Cline needs permission … [y] Approve   [n] Deny"). While a turn runs the
// last transcript line is a spinner: "⠹ Thinking... (esc to cancel)". The
// spinner can stay painted while the permission panel is up, so the panel
// wins.
const APPROVE_KEYS = /\[y\]\s*Approve\b.*\[n\]\s*Deny\b/i;
const PERMISSION_TITLE =
	/^\s*(?:Cline needs permission|Approve tool call\?)\s*$/i;
const ENTRY = /^ ?([*❯\u2800-\u28ff]) +(\S.*)$/u;
const SPINNER_FRAME = /^[\u2800-\u28ff]$/u;
const RULE = /^\s*─{10,}/;
const INPUT = /^\s*❯(?:\s|$)/;
const FAILED_ENTRY = /^Error\b/;

export function readClineScreen(frame: ScreenFrame): ScreenReading {
	const end = lastContentRow(frame);
	if (end < 0) return UNKNOWN;
	const lines = frame.lines;
	const from = Math.max(0, end - 16);

	for (let i = end; i >= from; i--) {
		if (!APPROVE_KEYS.test(lines[i])) continue;
		const panel = lines.slice(Math.max(0, i - 12), i);
		if (!panel.some((l) => PERMISSION_TITLE.test(l))) break;
		const body = panel
			.map((l) => l.trim())
			.filter((l) => l !== "" && !PERMISSION_TITLE.test(l));
		return reading("waiting", "cline.permission", body.join(" ") || null);
	}

	// Input box: rule, "❯ …" line(s), rule, within the bottom rows.
	let bottomRule = -1;
	let topRule = -1;
	for (let i = end; i >= from; i--) {
		if (!RULE.test(lines[i])) continue;
		if (bottomRule < 0) bottomRule = i;
		else {
			topRule = i;
			break;
		}
	}
	if (topRule < 0 || !INPUT.test(lines[topRule + 1] ?? "")) return UNKNOWN;

	// The last transcript entry. Entries start in column 1 with a marker: "❯"
	// (the user's prompt), "*" (a finished message or tool call) or a braille
	// spinner frame while the entry is still being produced ("⠼ Thinking...
	// (esc to cancel)", or the answer text as it streams in).
	for (let i = topRule - 1; i >= 0; i--) {
		const m = ENTRY.exec(lines[i]);
		if (!m) continue;
		if (SPINNER_FRAME.test(m[1])) return reading("working", "cline.spinner");
		if (m[1] === "*" && FAILED_ENTRY.test(m[2])) {
			return reading("failed", "cline.turn-error", m[2].trim());
		}
		break;
	}
	return reading("done", "cline.idle-prompt");
}

export const clineAdapter: AgentAdapter = {
	id: "cline",
	label: "Cline",
	binaries: ["cline"],
	titlePattern: /^Cline$/,
	settle: { ...DEFAULT_SETTLE, done: 300 },
	readScreen: readClineScreen,
};
