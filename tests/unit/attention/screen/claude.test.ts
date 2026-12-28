import { describe, expect, it } from "vitest";
import { claudeReader } from "../../../../services/attention/screen/claude";
import type { ScreenFrame } from "../../../../services/attention/types";
import { loadIndex, loadScreen, type ScreenFixture } from "./load-screen";

const INDEX = loadIndex("claude");
const CLAUDE_SCREENS = INDEX.map((f) => [f.name, f] as const);

function screen(name: string): ScreenFrame {
	const fixture = INDEX.find((f) => f.name === name);
	if (!fixture) throw new Error(`no fixture named ${name}`);
	return loadScreen("claude", fixture);
}

function screensNamed(pattern: RegExp): ScreenFrame[] {
	const hits = INDEX.filter((f: ScreenFixture) => pattern.test(f.name));
	if (hits.length === 0) throw new Error(`no fixture matches ${pattern}`);
	return hits.map((f) => loadScreen("claude", f));
}

function blank(cols: number, rows: number): ScreenFrame {
	return {
		cols,
		rows,
		lines: Array.from({ length: rows }, () => ""),
		cursorRow: 0,
		cursorCol: 0,
		altScreen: false,
		title: null,
	};
}

const REQUEST_WORDS =
	/Do you want|Would you like to proceed|Type something|Chat about this|requires approval|trust|Security notes|Choose the text style|text style that looks best/gi;

function withoutRequestText(frame: ScreenFrame): ScreenFrame {
	const lines = frame.lines.map((l) => l.replace(REQUEST_WORDS, "..."));
	return { ...frame, lines };
}

describe("claudeReader", () => {
	it.each(CLAUDE_SCREENS)(
		"readers match every selected Claude screen: %s",
		(_name, fixture) => {
			expect(claudeReader.read(loadScreen("claude", fixture))).toEqual(
				fixture.expect,
			);
		},
	);

	it("user menus read as unknown", () => {
		for (const frame of screensNamed(/user-menu/)) {
			expect(claudeReader.read(frame).state).toBe("unknown");
		}
	});

	it("Claude settle times", () => {
		expect(claudeReader.provider).toBe("claude");
		expect(claudeReader.settle).toEqual({
			working: 0,
			waiting: 250,
			idle: 400,
			failed: 500,
		});
	});

	it.each([
		"2-1-352-waiting-hook-permissionrequest-bash",
		"2-1-352-waiting-driver-forced-dialog-trust",
	])("a dialog without request text is a menu: %s", (name) => {
		const frame = screen(name);
		expect(claudeReader.read(frame).state).toBe("waiting");
		expect(claudeReader.read(withoutRequestText(frame))).toEqual({
			state: "menu",
			rule: "claude.unidentified-dialog",
		});
	});

	it("request text above the dialog's rule does not make a menu a wait", () => {
		const rule = "─".repeat(80);
		const lines = [
			"● Do you want me to continue?",
			"",
			rule,
			" Pick one",
			" ❯ 1. Alpha",
			"   2. Beta",
			"",
			" Enter to confirm · Esc to cancel",
		];
		const frame = { ...blank(80, lines.length), lines, cursorRow: 4 };
		expect(claudeReader.read({ ...frame, cursorCol: 1 })).toEqual({
			state: "menu",
			rule: "claude.unidentified-dialog",
		});
	});

	it("a shell prompt under the last frame reads as exited", () => {
		const frame = screen("2-1-352-done-hook-stop");
		let last = frame.lines.length - 1;
		while (last > 0 && frame.lines[last].trim() === "") last--;
		const row = Math.min(last + 1, frame.lines.length - 1);
		const lines = [...frame.lines];
		lines[row] = "user@host:repo$ ";
		expect(
			claudeReader.read({ ...frame, lines, cursorRow: row, cursorCol: 16 }),
		).toEqual({ state: "exited", rule: "claude.exited" });
	});

	it("a blank screen is unknown", () => {
		expect(claudeReader.read(blank(80, 24))).toEqual({
			state: "unknown",
			rule: "none",
		});
	});
});
