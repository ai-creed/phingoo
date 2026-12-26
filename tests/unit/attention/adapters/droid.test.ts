import { describe, expect, it } from "vitest";
import {
	droidAdapter,
	readDroidScreen,
} from "../../../../services/attention/detector/adapters/droid";
import { resolveAdapter } from "../../../../services/attention/detector/adapters/index";
import { loadFrame } from "./load-frame";

// Factory droid was only recorded signed out (tier no-login).
describe("Factory droid adapter (signed-out screens only)", () => {
	it("droid.login-menu: the login notice with its three-item menu is waiting", () => {
		const r = readDroidScreen(loadFrame("droid", "login-menu"));
		expect(r).toMatchObject({ state: "waiting", rule: "droid.login-menu" });
		expect(r.detail).toMatch(/^Please login with your Factory account/);
	});

	it("has no rule for the 'Authentication failed' page (never labelled): it is left to the generic adapter", () => {
		const frame = loadFrame("droid", "auth-failed");
		expect(frame.lines.join("\n")).toMatch(/Authentication failed/);
		expect(readDroidScreen(frame).rule).not.toMatch(/^droid\./);
	});

	it("is resolved by binary name", () => {
		expect(resolveAdapter("droid")).toBe(droidAdapter);
	});
});
