import { bottomLines } from "../screen-frame.js";
import type { AgentAdapter, ScreenFrame, ScreenReading } from "../types.js";
import { readGenericScreen } from "./generic.js";
import { DEFAULT_SETTLE, reading } from "./shared.js";

// Antigravity CLI (`agy`) needs a Google sign-in, so only its signed-out
// start is calibrated (1.6.4). All three pages are drawn on the alternate
// screen under the logo, with a key-hint footer as the last line:
// - the login menu: "Select login method:", the items "1. Continue with
//   Google" / "2. Use enterprise SSO" with a ">" cursor, and
//   "↑/↓ Navigate · enter Select";
// - the Google page: the OAuth link, then "If you aren't automatically
//   redirected, paste the authorization code below:" over an input field
//   and "shift+up/down Navigate";
// - the SSO page: "Workforce Identity Federation URL" over an input field
//   and "enter Sign in with SSO · esc Back".
// After one Ctrl+C the line "press ctrl+c again to exit" is added under the
// footer. Everything past the sign-in is read by the generic adapter.
//
// agy also reports its state over OSC 7501 (`app=antigravity`; signed out:
// `state=blocked:kind=auth`), but only to a terminal that answers its
// `OSC 7501 ; ?` check or with `AGY_CLI_OSC7501=on` in its environment;
// those reports are read by terminal-state.ts, not here.
const MENU_TITLE = /^\s*Select login method:\s*$/;
const MENU_ITEM =
	/^\s*(?:>\s+|\s{2})[12]\.\s+(?:Continue with Google|Use enterprise SSO)\s*$/;
const MENU_CURSOR = /^\s*>\s+[12]\.\s/;
const MENU_HINT = /^\s*↑\/↓ Navigate\s+·\s+enter Select\s*$/;
const CODE_PROMPT = /\bpaste the authorization code below:\s*$/;
const CODE_HINT = /^\s*shift\+up\/down Navigate\s*$/;
const SSO_TITLE = /^\s*Workforce Identity Federation URL\s*$/;
const SSO_HINT = /^\s*enter Sign in with SSO\s+·\s+esc Back\s*$/;
const EXIT_HINT = /^\s*press ctrl\+c again to exit\s*$/;

export function readAntigravityScreen(frame: ScreenFrame): ScreenReading {
	// The footer is the last line of each page (bar the exit hint).
	const tail = bottomLines(frame, 10).filter(
		(l) => l.trim() !== "" && !EXIT_HINT.test(l),
	);
	const footer = tail[tail.length - 1] ?? "";
	const above = tail.slice(0, -1);
	if (MENU_HINT.test(footer)) {
		const title = above.findIndex((l) => MENU_TITLE.test(l));
		const items = title < 0 ? [] : above.slice(title + 1);
		if (
			items.length === 2 &&
			items.every((l) => MENU_ITEM.test(l)) &&
			items.filter((l) => MENU_CURSOR.test(l)).length === 1
		) {
			return reading(
				"waiting",
				"antigravity.login-menu",
				"Select login method",
			);
		}
	} else if (CODE_HINT.test(footer)) {
		// Only the input field sits between the prompt and the footer.
		if (above.slice(-2).some((l) => CODE_PROMPT.test(l))) {
			return reading(
				"waiting",
				"antigravity.auth-code",
				"Paste the authorization code",
			);
		}
	} else if (SSO_HINT.test(footer)) {
		if (above.slice(-2).some((l) => SSO_TITLE.test(l))) {
			return reading(
				"waiting",
				"antigravity.sso-url",
				"Workforce Identity Federation URL",
			);
		}
	}
	return readGenericScreen(frame);
}

export const antigravityAdapter: AgentAdapter = {
	id: "antigravity",
	label: "Antigravity CLI",
	binaries: ["agy"],
	titlePattern: null,
	settle: DEFAULT_SETTLE,
	readScreen: readAntigravityScreen,
};
