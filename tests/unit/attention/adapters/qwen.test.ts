import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveAdapter } from "../../../../services/attention/detector/adapters/index";
import {
	qwenAdapter,
	readQwenScreen,
} from "../../../../services/attention/detector/adapters/qwen";
import { frameFromText } from "../../../../services/attention/detector/screen-frame";

// Real screens cut from corpus recordings of the Qwen Code binary
// (scripted-model tier). The file name starts with the expected reading.
const DIR = path.join(__dirname, "../../../fixtures/attention/qwen");
const SCREENS = readdirSync(DIR).filter((f) => f.endsWith(".txt"));
const screen = (name: string) => readFileSync(path.join(DIR, name), "utf8");
const read = (name: string, title: string | null = null) =>
	readQwenScreen({ ...frameFromText(screen(name)), title });

const EXPECTED: Record<string, string> = {
	idle: "done",
	working: "working",
	dialog: "waiting",
	failed: "failed",
};

describe("qwen adapter on recorded screens", () => {
	it("has fixtures for every state", () => {
		const prefixes = new Set(SCREENS.map((f) => f.split("-")[0]));
		expect([...prefixes].sort()).toEqual([
			"dialog",
			"failed",
			"idle",
			"working",
		]);
	});

	it.each(SCREENS)("%s", (file) => {
		expect(read(file).state).toBe(EXPECTED[file.split("-")[0]]);
	});

	it("reads the idle input box, with the placeholder or a suggestion", () => {
		expect(read("idle-prompt-0.30.9.txt").rule).toBe("qwen.idle-prompt");
		expect(screen("idle-suggestion-0.30.9.txt")).not.toMatch(
			/Type your message/,
		);
		expect(read("idle-suggestion-0.30.9.txt").rule).toBe("qwen.idle-prompt");
	});

	it("reads the spinner row whatever its text is", () => {
		expect(read("working-tip-wrapped-0.30.9.txt").rule).toBe("qwen.spinner");
		expect(read("working-yolo-0.30.9.txt").rule).toBe("qwen.spinner");
	});

	it("reads the spinner row when its hint wraps onto the next line", () => {
		// Bottom of an 80-column recording (qwen 0.30.9, long-think): the tip
		// pushes "cancel)" onto a second line.
		const text = [
			"  > summarize what this repo does",
			"",
			"  ⠦Tip: Use /btw to ask a quick side question without interrupt (36s · esc to",
			"                                                               cancel)",
			"  ────────────────────────────────────────────────────────────────────────────",
			"  >   Type your message or @path/to/file",
			"  ─────────────────────────────── ⏸ Ask permissions (shift + tab to cycle) ──",
			"  ➜ q-young-orchard-svc · git:(master) · scripted-model",
			"  Enter to steer · Ctrl+Q to queue",
		].join("\n");
		expect(text).not.toMatch(/esc to cancel/);
		expect(readQwenScreen(frameFromText(text)).rule).toBe("qwen.spinner");
	});

	it("quotes the question of each dialog", () => {
		expect(read("dialog-shell-0.30.9.txt")).toEqual({
			state: "waiting",
			rule: "qwen.dialog",
			detail: "Allow execution of: 'mkdir, cp'?",
		});
		expect(read("dialog-write-0.30.9.txt").detail).toBe("Apply this change?");
		expect(read("dialog-edit-diff-0.30.9.txt").detail).toBe(
			"Apply this change?",
		);
	});

	it("reads the provider picker of a first run", () => {
		expect(read("dialog-provider-0.29.10.txt")).toEqual({
			state: "waiting",
			rule: "qwen.menu",
			detail: "Connect a Provider",
		});
	});

	it("reads an API error that ended the turn as failed", () => {
		const r = read("failed-api-error-0.29.10.txt");
		expect(r.rule).toBe("qwen.api-error");
		expect(r.detail).toMatch(/API Error: 400/);
	});

	it("is not fooled by a dialog and a spinner quoted in the transcript", () => {
		const text = screen("idle-quoted-dialog-0.30.9.txt");
		expect(text).toMatch(/1\. Allow once/);
		expect(text).toMatch(/esc to cancel/);
		expect(read("idle-quoted-dialog-0.30.9.txt").rule).toBe("qwen.idle-prompt");
	});
});

describe("qwen adapter fallbacks", () => {
	it("falls back to the terminal title when the screen says nothing", () => {
		const blank = frameFromText("\n\n");
		const at = (title: string) => readQwenScreen({ ...blank, title }).state;
		expect(at("◐\uFE0E Qwen - repo")).toBe("working");
		expect(at("✳\uFE0E Qwen - repo")).toBe("waiting");
		// The plain title does not tell idle from done or failed.
		expect(at("Qwen - repo")).toBe("unknown");
	});

	it("is registered for the qwen binary", () => {
		expect(resolveAdapter("qwen")).toBe(qwenAdapter);
		expect(resolveAdapter("node_modules/.bin/qwen --yolo")).toBe(qwenAdapter);
	});
});
