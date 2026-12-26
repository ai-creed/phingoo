import { describe, expect, it } from "vitest";
import {
	cursorAdapter,
	readCursorScreen,
} from "../../../../services/attention/detector/adapters/cursor";
import { resolveAdapter } from "../../../../services/attention/detector/adapters/index";
import { loadFrame } from "./load-frame";

// Cursor CLI was only recorded signed out (tier no-login, 2026.12.23).
describe("Cursor CLI adapter (signed-out screens only)", () => {
	it("cursor.login-splash: 'Press any key to log in...' is waiting", () => {
		for (const name of ["login-splash", "login-splash-resized"]) {
			expect(readCursorScreen(loadFrame("cursor", name))).toMatchObject({
				state: "waiting",
				rule: "cursor.login-splash",
			});
		}
	});

	it("cursor.login-link: the browser login link under 'Signing in' is waiting", () => {
		const frame = loadFrame("cursor", "login-link");
		expect(frame.lines.join("\n")).toMatch(/cursor\.com\/loginDeepControl/);
		expect(readCursorScreen(frame)).toMatchObject({
			state: "waiting",
			rule: "cursor.login-link",
		});
	});

	it("cursor.login-failed: 'Login failed or timed out.' is failed, before and after the process exits", () => {
		const exited = loadFrame("cursor", "login-failed-exited");
		expect(exited.lines.join("\n")).toMatch(
			/Authentication required to use Cursor Agent/,
		);
		for (const frame of [loadFrame("cursor", "login-failed"), exited]) {
			expect(readCursorScreen(frame)).toMatchObject({
				state: "failed",
				rule: "cursor.login-failed",
			});
		}
	});

	it("is resolved by both binary names", () => {
		expect(resolveAdapter("agent")).toBe(cursorAdapter);
		expect(resolveAdapter("cursor-agent --resume")).toBe(cursorAdapter);
		expect(resolveAdapter("/root/.local/bin/agent")).toBe(cursorAdapter);
		// Not in command position: another program's argument.
		expect(resolveAdapter("npm run agent")).not.toBe(cursorAdapter);
	});
});
