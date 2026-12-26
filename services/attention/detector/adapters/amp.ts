import { lastContentRow } from "../screen-frame.js";
import type { AgentAdapter, ScreenFrame, ScreenReading } from "../types.js";
import { readGenericScreen } from "./generic.js";
import { DEFAULT_SETTLE, reading } from "./shared.js";

// Amp needs an ampcode.com account, so only its signed-out start is
// calibrated: "No API key found. Starting login flow..." followed by the
// line-mode question "Would you like to log in to Amp? [(y)es, (n)o]:".
// Everything past the login is read by the generic adapter.
const LOGIN_OPEN = /^Would you like to log in to Amp\?[^\n]*\]:\s*$/;

export function readAmpScreen(frame: ScreenFrame): ScreenReading {
	const end = lastContentRow(frame);
	if (end >= 0 && LOGIN_OPEN.test(frame.lines[end])) {
		return reading(
			"waiting",
			"amp.login-prompt",
			"Would you like to log in to Amp?",
		);
	}
	return readGenericScreen(frame);
}

export const ampAdapter: AgentAdapter = {
	id: "amp",
	label: "Amp",
	binaries: ["amp"],
	titlePattern: null,
	settle: DEFAULT_SETTLE,
	readScreen: readAmpScreen,
};
