import type { AgentAdapter, ScreenFrame, ScreenReading } from "../types.js";
import { readOpencodeFamilyScreen } from "./opencode.js";
import { DEFAULT_SETTLE } from "./shared.js";

// Kilo Code CLI 7.x is a fork of opencode and draws the same chrome (input
// box, "esc interrupt" footer, "△ Permission required" dialog), so it shares
// opencode's reader under its own rule ids.
export function readKiloScreen(frame: ScreenFrame): ScreenReading {
	return readOpencodeFamilyScreen("kilo", frame);
}

export const kiloAdapter: AgentAdapter = {
	id: "kilo",
	label: "Kilo Code",
	binaries: ["kilo", "kilocode"],
	titlePattern: /^Kilo CLI\b|\bKilo Code\b/,
	settle: { ...DEFAULT_SETTLE, done: 300 },
	readScreen: readKiloScreen,
};
