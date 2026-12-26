import { bottomLines } from "../screen-frame.js";
import type { AgentAdapter, ScreenFrame, ScreenReading } from "../types.js";
import { readGenericScreen } from "./generic.js";
import { DEFAULT_SETTLE, reading } from "./shared.js";

// Factory's droid needs a Factory account, so only its signed-out start is
// calibrated: under the (empty) input box it prints "Please login with your
// Factory account to continue." and a three-item menu with a ">" cursor
// (Login / Sign in to a Factory Custom Deployment / Exit). Everything past
// the login is read by the generic adapter.
const LOGIN_NOTICE = /^\s*Please login with your Factory account\b/;
const MENU_ITEM =
	/^\s*(?:>\s+|\s{2})(?:Login|Sign in to a Factory Custom Deployment|Exit)\s*$/;
const CURSOR = /^\s*>\s+\S/;

export function readDroidScreen(frame: ScreenFrame): ScreenReading {
	const tail = bottomLines(frame, 8);
	const notice = tail.findIndex((l) => LOGIN_NOTICE.test(l));
	if (notice >= 0) {
		const menu = tail.slice(notice + 1).filter((l) => l.trim() !== "");
		if (
			menu.length >= 2 &&
			menu.every((l) => MENU_ITEM.test(l)) &&
			menu.some((l) => CURSOR.test(l))
		) {
			return reading(
				"waiting",
				"droid.login-menu",
				"Please login with your Factory account to continue.",
			);
		}
	}
	return readGenericScreen(frame);
}

export const droidAdapter: AgentAdapter = {
	id: "droid",
	label: "Factory Droid",
	binaries: ["droid"],
	titlePattern: null,
	settle: DEFAULT_SETTLE,
	readScreen: readDroidScreen,
};
