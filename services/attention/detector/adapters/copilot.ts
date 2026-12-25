import { lastContentRow } from "../screen-frame.js";
import type { AgentAdapter, ScreenFrame, ScreenReading } from "../types.js";
import { DEFAULT_SETTLE, UNKNOWN, reading, unbox } from "./shared.js";

// GitHub Copilot CLI is a full-screen TUI. Bottom-up it draws EITHER
//   a status line ("● Working ctrl+c interrupt" while a turn runs, the mode
//   hints "… · / commands · ? help …" when idle), the input box (a "❯" line
//   between two rules) and the working directory,
// OR a boxed dialog that replaces all of it: a question, numbered choices
// with a "❯" cursor and "↑/↓ to navigate · enter to select · esc to cancel".
// Everything above is transcript; its entries start in column 1 with a
// marker ("❯" prompt, "●" message/tool, "✗" failure).
const INTERRUPT = /\bctrl\+c interrupt\b/i;
const DIALOG_HINT = /\benter to (?:select|confirm|submit)\b|\besc to cancel\b/i;
const DIALOG_CURSOR = /^\s*│\s*❯\s*(?:\d+\.\s+)?\S/;
const BOX_BOTTOM = /^\s*╰─{6,}/;
const RULE = /^\s*─{10,}/;
const INPUT = /^\s*❯(?:\s|$)/;
const QUESTION = /\?\s*$/;
const ENTRY = /^\s?([❯●✗◎○◉!])\s+\S/;

export function readCopilotScreen(frame: ScreenFrame): ScreenReading {
	const end = lastContentRow(frame);
	if (end < 0) return UNKNOWN;
	const lines = frame.lines;

	if (BOX_BOTTOM.test(lines[end])) {
		const from = Math.max(0, end - 30);
		const box = lines.slice(from, end);
		const hasHint = box.slice(-4).some((l) => DIALOG_HINT.test(l));
		const hasCursor = box.some((l) => DIALOG_CURSOR.test(l));
		if (hasHint && hasCursor) {
			const question = [...box]
				.reverse()
				.map(unbox)
				.find((l) => QUESTION.test(l));
			return reading("waiting", "copilot.dialog", question ?? null);
		}
	}

	if (INTERRUPT.test(lines[end])) {
		return reading("working", "copilot.interrupt-hint");
	}

	// Idle: status line, rule, "❯" input line(s), rule.
	if (end < 3 || !RULE.test(lines[end - 1])) return UNKNOWN;
	let top = -1;
	for (let i = end - 2; i >= Math.max(0, end - 12); i--) {
		if (RULE.test(lines[i])) {
			top = i;
			break;
		}
	}
	if (top < 0 || !INPUT.test(lines[top + 1] ?? "")) return UNKNOWN;

	// The last transcript entry above the box (skipping the cwd line).
	for (let i = top - 2; i >= 0; i--) {
		const m = ENTRY.exec(lines[i]);
		if (!m) continue;
		if (m[1] === "✗") {
			return reading(
				"failed",
				"copilot.turn-error",
				lines[i].replace(/^\s?✗\s+/, "").trim(),
			);
		}
		break;
	}
	return reading("done", "copilot.idle-prompt");
}

export const copilotAdapter: AgentAdapter = {
	id: "copilot",
	label: "GitHub Copilot CLI",
	binaries: ["copilot"],
	titlePattern: /\bGitHub Copilot$/,
	settle: { ...DEFAULT_SETTLE, done: 300 },
	readScreen: readCopilotScreen,
};
