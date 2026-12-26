import { describe, expect, it } from "vitest";
import {
	antigravityAdapter,
	readAntigravityScreen,
} from "../../../../services/attention/detector/adapters/antigravity";
import { resolveAdapter } from "../../../../services/attention/detector/adapters/index";
import { lastContentRow } from "../../../../services/attention/detector/screen-frame";
import { TerminalStateReader } from "../../../../services/attention/detector/terminal-state";
import { loadFrame } from "./load-frame";

// Antigravity CLI was only recorded signed out (tier no-login, agy 1.6.4).
describe("Antigravity adapter (signed-out screens only)", () => {
	it("antigravity.login-menu: 'Select login method:' with its two items is waiting", () => {
		const r = readAntigravityScreen(loadFrame("antigravity", "login-menu"));
		expect(r).toMatchObject({
			state: "waiting",
			rule: "antigravity.login-menu",
		});
	});

	it("antigravity.login-menu: also after a resize to 140x30", () => {
		expect(
			readAntigravityScreen(loadFrame("antigravity", "login-menu-140x30")),
		).toMatchObject({ state: "waiting", rule: "antigravity.login-menu" });
	});

	it("antigravity.login-menu: also with the second item selected", () => {
		const frame = loadFrame("antigravity", "login-menu-sso-selected");
		expect(frame.lines.join("\n")).toMatch(/> 2\. Use enterprise SSO/);
		expect(readAntigravityScreen(frame)).toMatchObject({
			state: "waiting",
			rule: "antigravity.login-menu",
		});
	});

	it("antigravity.login-menu: the menu is still up under 'press ctrl+c again to exit'", () => {
		const frame = loadFrame("antigravity", "login-menu-exit-hint");
		expect(frame.lines.join("\n")).toMatch(/press ctrl\+c again to exit/);
		expect(readAntigravityScreen(frame)).toMatchObject({
			state: "waiting",
			rule: "antigravity.login-menu",
		});
	});

	it("antigravity.auth-code: the Google page asking for the authorization code is waiting", () => {
		for (const name of ["auth-code", "auth-code-100x30"]) {
			expect(
				readAntigravityScreen(loadFrame("antigravity", name)),
			).toMatchObject({ state: "waiting", rule: "antigravity.auth-code" });
		}
	});

	it("antigravity.sso-url: the enterprise SSO page asking for the provider URL is waiting", () => {
		expect(
			readAntigravityScreen(loadFrame("antigravity", "sso-url")),
		).toMatchObject({ state: "waiting", rule: "antigravity.sso-url" });
	});

	it("does not match the menu text once something else is drawn under it", () => {
		const frame = loadFrame("antigravity", "login-menu");
		const end = lastContentRow(frame);
		const lines = [...frame.lines];
		lines[end + 2] = "$ ";
		const r = readAntigravityScreen({ ...frame, lines, cursorRow: end + 2 });
		expect(r.rule).not.toMatch(/^antigravity\./);
	});

	// The two OSC 7501 bodies agy 1.6.4 sent in the corpus recordings made
	// with AGY_CLI_OSC7501=on (antigravity-1.6.4-login-sso-back-osc-006):
	// at start-up, and after the second Ctrl+C just before it exits.
	it("its signed-out OSC 7501 reports read as needs-input, then the end", () => {
		const reader = new TerminalStateReader();
		expect(
			reader.push(
				"state=blocked:kind=auth:app=antigravity:msg=U2lnbiBpbiByZXF1aXJlZA==",
				1000,
			),
		).toMatchObject({
			source: "terminal",
			kind: "needs-input",
			detail: "Sign in required",
		});
		expect(reader.push("state=idle:app=antigravity", 2000)).toMatchObject({
			kind: "turn-end",
		});
	});

	it("is resolved by binary name", () => {
		expect(resolveAdapter("agy")).toBe(antigravityAdapter);
		expect(resolveAdapter("/root/.local/bin/agy --continue")).toBe(
			antigravityAdapter,
		);
	});
});
