import type { AgentAdapter, ScreenFrame, ScreenReading } from "../types.js";
import { type GeminiDialect, readGeminiFamilyScreen } from "./gemini.js";
import { DEFAULT_SETTLE } from "./shared.js";

// Qwen Code is a fork of Gemini CLI and keeps its layout (see `gemini.ts`),
// drawn on the alternate screen, with these differences:
//
//   status row   " ⠴ (3s · ↓ 11 tokens · esc to cancel)"   two lines above
//   input box    " >   Type your message or @path/to/file"  between two rules;
//                the glyph is "*" in YOLO mode, and after a turn the box
//                shows a suggested next prompt instead of the placeholder
//   footer       " ➜ repo · git:(branch) · model", then while a turn runs
//                " Enter to steer · Ctrl+Q to queue"
//   approval     "? Shell <cmd> ←" … " › 1. Yes, allow once" … and below it
//                " ⠏ Waiting for user confirmation..." (no input box)
//   sign-in      "Connect a Provider" with a "›" cursor and no numbers
//
// Calibrated on corpus recordings of @qwen-code/qwen-code 0.29.10 and 0.30.9
// (real screens under tests/fixtures/attention/qwen/).

// "◐︎ Qwen - repo" while working, "✳︎ Qwen - repo" when blocked on the user,
// plain "Qwen - repo" otherwise (idle, done or failed: not told apart).
const TITLE = /^\s*(?:([◐◑◒◓])|(✳))\uFE0E?\s*Qwen\b/u;

export const QWEN_DIALECT: GeminiDialect = {
	id: "qwen",
	prompt: /^\s{0,4}[│┃]?\s?[>*!]\s{1,3}(?:\S.*)?$/,
	promptDepth: 7,
	statusReach: 5,
	// "✕ [API Error: 400 …] (Press Ctrl+Y to retry)"
	errorLine: /^\s*[✕✖×]\uFE0E?\s+\[?(?:API Error|Error)\b/u,
	errorTail: /^\s*(?:ℹ\s|\s{4,}\S|[█▐░]?\s*$)/,
	chrome: /^\s*(?:[─━═]{6,}.*|[█▐░]?\s*)$/,
	plainMenuHeading:
		/\b(?:Connect a Provider|Select Auth(?:entication)? Method)\b/,
	title(title) {
		const m = TITLE.exec(title);
		if (!m) return null;
		return m[1] ? "working" : "waiting";
	},
};

export function readQwenScreen(frame: ScreenFrame): ScreenReading {
	return readGeminiFamilyScreen(frame, QWEN_DIALECT);
}

export const qwenAdapter: AgentAdapter = {
	id: "qwen",
	label: "Qwen Code",
	binaries: ["qwen"],
	titlePattern: /\bqwen\b/i,
	settle: { ...DEFAULT_SETTLE, done: 400 },
	readScreen: readQwenScreen,
};
