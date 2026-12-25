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
const SPINNER = /\(esc to (?:cancel|interrupt)\)\s*$/i;
const RULE = /^\s*─{10,}/;
const INPUT = /^\s*❯(?:\s|$)/;
const FAILED_ENTRY =
	/^\s?(?:x|✗|!)\s+(?:Error\b|API (?:request|error)\b|Request failed\b)/i;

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

	let last = topRule - 1;
	while (last >= 0 && lines[last].trim() === "") last--;
	if (last >= 0 && SPINNER.test(lines[last])) {
		return reading("working", "cline.spinner");
	}
	if (last >= 0 && FAILED_ENTRY.test(lines[last])) {
		return reading("failed", "cline.turn-error", lines[last].trim());
	}
	return reading("done", "cline.idle-prompt");
}

export const clineAdapter: AgentAdapter = {
	id: "cline",
	label: "Cline",
	binaries: ["cline"],
	titlePattern: /^Cline$/,
	settle: DEFAULT_SETTLE,
	readScreen: readClineScreen,
};
