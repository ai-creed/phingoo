import { bottomLines } from "../screen-frame.js";
import type { AgentAdapter, ScreenFrame, ScreenReading } from "../types.js";
import { readGenericScreen } from "./generic.js";
import { DEFAULT_SETTLE, reading } from "./shared.js";

// Auggie needs an Augment account, so only its signed-out start is
// calibrated: the folder-trust dialog ("Do you trust this folder?" …
// "→ Cancel / Trust and continue" … "↑↓ navigate  enter select …") and the
// login page ("→ Login to continue" … "Enter to open your browser · Esc to
// exit"). Everything past the login is read by the generic adapter.
const TRUST_HINT = /↑↓ navigate\s+enter select\b/;
const TRUST_QUESTION = /^\s*Do you trust this folder\?\s*$/;
const CURSOR = /^\s*→\s+\S/;
const LOGIN_ITEM = /^\s*→\s+Login to continue\s*$/;
const LOGIN_HINT = /^\s*Enter to open your browser\b/;

export function readAuggieScreen(frame: ScreenFrame): ScreenReading {
	const tail = bottomLines(frame, 14);
	const hint = tail.findIndex((l) => TRUST_HINT.test(l));
	// Past the hint only the dialog's closing rule may follow: once answered,
	// the dialog scrolls up and the next page is drawn under it.
	if (
		hint >= 0 &&
		tail.length - hint <= 3 &&
		tail.slice(0, hint).some((l) => CURSOR.test(l)) &&
		tail.some((l) => TRUST_QUESTION.test(l))
	) {
		return reading(
			"waiting",
			"auggie.trust-dialog",
			"Do you trust this folder?",
		);
	}
	const last = tail.slice(-4);
	if (
		last.some((l) => LOGIN_HINT.test(l)) &&
		last.some((l) => LOGIN_ITEM.test(l))
	) {
		return reading("waiting", "auggie.login", "Login to continue");
	}
	return readGenericScreen(frame);
}

export const auggieAdapter: AgentAdapter = {
	id: "auggie",
	label: "Auggie",
	binaries: ["auggie"],
	titlePattern: null,
	settle: DEFAULT_SETTLE,
	readScreen: readAuggieScreen,
};
