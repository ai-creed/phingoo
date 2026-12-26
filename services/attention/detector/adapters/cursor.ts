import { bottomLines } from "../screen-frame.js";
import type { AgentAdapter, ScreenFrame, ScreenReading } from "../types.js";
import { readGenericScreen } from "./generic.js";
import { DEFAULT_SETTLE, reading } from "./shared.js";

// Cursor CLI (`agent` / `cursor-agent`) needs a Cursor login, so only its
// signed-out start is calibrated (2026.12.23):
// - the splash, centred on an otherwise empty screen: "Cursor Agent",
//   "v<version>", "Press any key to log in...";
// - the browser login it starts on any key: "Signing in", "If your browser
//   didn't open, click this link to log in:", the cursor.com link (wrapped
//   over several rows) and "Press q to show a QR code to log in from
//   another device" as the last line;
// - the end of a login that did not complete: "✗ Login failed" /
//   "Login failed or timed out.", after which the process exits with
//   code 1 and prints "Authentication required to use Cursor Agent. …".
// Everything past the login is read by the generic adapter.
const SPLASH_PROMPT = /^\s*Press any key to log in\.\.\.\s*$/;
const SPLASH_VERSION = /^\s*v\d{4}\.\d{1,2}\.\d{1,2}(?:-[0-9a-z.]+)?\s*$/;
const SPLASH_NAME = /^\s*Cursor Agent\s*$/;
const LINK_INTRO =
	/^\s*If your browser didn't open, click this link to log in:\s*$/;
const LINK_QR =
	/^\s*Press q to show a QR code to log in from another device\s*$/;
const SIGNING_IN = /^\s*Signing in\s*$/;
const FAILED_MARK = /^\s*✗ Login failed\s*$/;
const FAILED_TEXT = /^\s*Login failed or timed out\.\s*$/;
const AUTH_REQUIRED = /^\s*Authentication required to use Cursor Agent\./;

export function readCursorScreen(frame: ScreenFrame): ScreenReading {
	const tail = bottomLines(frame, 12).filter((l) => l.trim() !== "");
	const n = tail.length;
	if (
		n >= 3 &&
		SPLASH_PROMPT.test(tail[n - 1]) &&
		SPLASH_VERSION.test(tail[n - 2]) &&
		SPLASH_NAME.test(tail[n - 3])
	) {
		return reading("waiting", "cursor.login-splash", "Press any key to log in");
	}
	if (n >= 3 && LINK_QR.test(tail[n - 1])) {
		const intro = tail.findIndex((l) => LINK_INTRO.test(l));
		if (intro >= 1 && SIGNING_IN.test(tail[intro - 1])) {
			return reading("waiting", "cursor.login-link", "Log in in your browser");
		}
	}
	// The failure notice, alone or followed by the line the exiting process
	// prints under it.
	const end = n >= 1 && AUTH_REQUIRED.test(tail[n - 1]) ? n - 1 : n;
	if (
		end >= 2 &&
		FAILED_TEXT.test(tail[end - 1]) &&
		FAILED_MARK.test(tail[end - 2])
	) {
		return reading(
			"failed",
			"cursor.login-failed",
			"Login failed or timed out.",
		);
	}
	return readGenericScreen(frame);
}

export const cursorAdapter: AgentAdapter = {
	id: "cursor",
	label: "Cursor CLI",
	binaries: ["agent", "cursor-agent"],
	titlePattern: null,
	settle: DEFAULT_SETTLE,
	readScreen: readCursorScreen,
};
