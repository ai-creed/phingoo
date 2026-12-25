import { describe, expect, it } from "vitest";
import {
	copilotAdapter,
	readCopilotScreen,
} from "../../../../services/attention/detector/adapters/copilot";
import { resolveAdapter } from "../../../../services/attention/detector/adapters/index";
import { loadFrame } from "./load-frame";

const read = (name: string) => readCopilotScreen(loadFrame("copilot", name));

describe("GitHub Copilot CLI adapter", () => {
	it("copilot.dialog: the folder-trust dialog is waiting", () => {
		const r = read("trust-dialog");
		expect(r).toMatchObject({ state: "waiting", rule: "copilot.dialog" });
		expect(r.detail).toMatch(/Do you trust the files in this folder\?/);
	});

	it("copilot.dialog: the run-command approval is waiting, on both versions and after a resize", () => {
		for (const name of [
			"permission-shell",
			"permission-shell-1.0.118",
			"permission-resized",
		]) {
			const r = read(name);
			expect(r, name).toMatchObject({
				state: "waiting",
				rule: "copilot.dialog",
			});
			expect(r.detail, name).toMatch(/Do you want to run this command\?/);
		}
	});

	it("copilot.interrupt-hint: the status line's 'ctrl+c interrupt' is working", () => {
		expect(read("working")).toMatchObject({
			state: "working",
			rule: "copilot.interrupt-hint",
		});
	});

	it("copilot.idle-prompt: the input box with the idle status line is done", () => {
		for (const name of [
			"idle-fresh",
			"done-after-turn",
			"done-after-deny",
			"done-after-cancel",
		]) {
			expect(read(name), name).toMatchObject({
				state: "done",
				rule: "copilot.idle-prompt",
			});
		}
	});

	it("copilot.idle-prompt: an answer that quotes dialog text stays done", () => {
		const frame = loadFrame("copilot", "done-decoy-text");
		expect(frame.lines.join("\n")).toMatch(
			/y\/n|Allow once|Press Enter|esc to interrupt/i,
		);
		expect(readCopilotScreen(frame).state).toBe("done");
	});

	it("copilot.turn-error: a '✗ 403 …' entry as the last thing in the transcript is failed", () => {
		const r = read("failed-api-error");
		expect(r).toMatchObject({ state: "failed", rule: "copilot.turn-error" });
		expect(r.detail).toMatch(/^\d{3} /);
	});

	it("reads nothing from an empty screen", () => {
		const frame = loadFrame("copilot", "working");
		expect(
			readCopilotScreen({ ...frame, lines: frame.lines.map(() => "") }).state,
		).toBe("unknown");
	});

	it("is resolved by binary name and by terminal title", () => {
		expect(resolveAdapter("copilot")).toBe(copilotAdapter);
		expect(resolveAdapter(null, "Fix the tests - GitHub Copilot")).toBe(
			copilotAdapter,
		);
	});
});
