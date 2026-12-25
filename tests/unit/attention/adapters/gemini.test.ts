import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	geminiAdapter,
	readGeminiScreen,
} from "../../../../services/attention/detector/adapters/gemini";
import { resolveAdapter } from "../../../../services/attention/detector/adapters/index";
import { frameFromText } from "../../../../services/attention/detector/screen-frame";

// Real screens cut from corpus recordings of the Gemini CLI binary
// (scripted-model tier). The file name starts with the expected reading.
const DIR = path.join(__dirname, "../../../fixtures/attention/gemini");
const SCREENS = readdirSync(DIR).filter((f) => f.endsWith(".txt"));
const screen = (name: string) => readFileSync(path.join(DIR, name), "utf8");
const read = (name: string, title: string | null = null) =>
	readGeminiScreen({ ...frameFromText(screen(name)), title });

const EXPECTED: Record<string, string> = {
	idle: "done",
	working: "working",
	dialog: "waiting",
	failed: "failed",
};

describe("gemini adapter on recorded screens", () => {
	it("has fixtures for every state", () => {
		const prefixes = new Set(SCREENS.map((f) => f.split("-")[0]));
		expect([...prefixes].sort()).toEqual([
			"dialog",
			"failed",
			"idle",
			"working",
		]);
	});

	it.each(SCREENS.filter((f) => f !== "idle-slash-menu-0.70.0.txt"))(
		"%s",
		(file) => {
			expect(read(file).state).toBe(EXPECTED[file.split("-")[0]]);
		},
	);

	it("reads the idle input box", () => {
		expect(read("idle-prompt-0.70.0.txt")).toEqual({
			state: "done",
			rule: "gemini.idle-prompt",
			detail: null,
		});
	});

	it("reads the spinner whatever its text is", () => {
		expect(read("working-thinking-0.70.0.txt").rule).toBe("gemini.spinner");
		expect(read("working-executing-hook-0.62.0.txt").rule).toBe(
			"gemini.spinner",
		);
		expect(read("working-retrying-0.70.0.txt").rule).toBe("gemini.spinner");
		expect(read("working-shell-running-0.62.0.txt").rule).toBe(
			"gemini.spinner",
		);
	});

	it("reads a prompt queued during start-up as working", () => {
		expect(read("working-queued-0.54.4.txt").rule).toBe("gemini.queued");
	});

	it("quotes the question of each dialog", () => {
		expect(read("dialog-shell-0.70.0.txt")).toEqual({
			state: "waiting",
			rule: "gemini.dialog",
			detail: "Allow execution of [Shell]?",
		});
		expect(read("dialog-write-0.54.4.txt").detail).toBe("Apply this change?");
		expect(read("dialog-edit-diff-0.62.0.txt").detail).toBe(
			"Apply this change?",
		);
		expect(read("dialog-folder-trust-0.70.0.txt").detail).toBe(
			"Do you trust the files in this folder?",
		);
		expect(read("dialog-auth-0.54.4.txt").detail).toBe(
			"How would you like to authenticate for this project?",
		);
		expect(read("dialog-quota-0.62.0.txt").detail).toMatch(
			/^Usage limit reached/,
		);
	});

	it("reads an API error that ended the turn as failed", () => {
		const r = read("failed-api-error-0.70.0.txt");
		expect(r.rule).toBe("gemini.api-error");
		expect(r.detail).toMatch(/API Error/);
		expect(read("failed-quota-stop-0.62.0.txt").detail).toMatch(/quota/i);
	});

	it("is not fooled by a dialog and a spinner quoted in the transcript", () => {
		const text = screen("idle-quoted-dialog-0.62.0.txt");
		expect(text).toMatch(/1\. Allow once/);
		expect(text).toMatch(/esc to cancel/);
		expect(read("idle-quoted-dialog-0.62.0.txt").rule).toBe(
			"gemini.idle-prompt",
		);
	});

	it("says nothing while the slash-command menu covers the footer", () => {
		expect(read("idle-slash-menu-0.70.0.txt").state).toBe("unknown");
	});

	it("an error stops counting once a later turn has answered", () => {
		const failed = screen("failed-api-error-0.70.0.txt").split("\n");
		const at = failed.findIndex((l) => l.includes("? for shortcuts"));
		expect(at).toBeGreaterThan(0);
		failed.splice(at, 0, "✦ Here is the answer to your next question.", "");
		expect(readGeminiScreen(frameFromText(failed.join("\n"))).state).toBe(
			"done",
		);
	});

	it("a dialog with the spinner gone but no cursor line is not waiting", () => {
		const text = screen("dialog-shell-0.70.0.txt").replace("● 1.", "  1.");
		expect(readGeminiScreen(frameFromText(text)).state).not.toBe("waiting");
	});
});

describe("gemini adapter fallbacks", () => {
	it("falls back to the terminal title when the screen says nothing", () => {
		const blank = frameFromText("\n\n");
		const at = (title: string) => readGeminiScreen({ ...blank, title }).state;
		expect(at("◇  Ready (repo)")).toBe("done");
		expect(at("✦  Working… (repo)")).toBe("working");
		expect(at("✋  Action Required (repo)")).toBe("waiting");
		expect(at("bash")).toBe("unknown");
		expect(readGeminiScreen(blank).state).toBe("unknown");
	});

	it("prefers the screen over the title", () => {
		// The quota dialog leaves the title at "Working…".
		expect(read("dialog-quota-0.62.0.txt", "✦  Working… (repo)").state).toBe(
			"waiting",
		);
	});

	it("is unknown on a plain shell", () => {
		expect(readGeminiScreen(frameFromText("$ ls\nREADME.md\n$ ")).state).toBe(
			"unknown",
		);
	});

	it("is registered for the gemini binary", () => {
		expect(resolveAdapter("gemini")).toBe(geminiAdapter);
		expect(resolveAdapter("/usr/local/bin/gemini --yolo")).toBe(geminiAdapter);
		expect(resolveAdapter(null, "◇  Ready (gemini-demo)")).toBe(geminiAdapter);
	});
});
