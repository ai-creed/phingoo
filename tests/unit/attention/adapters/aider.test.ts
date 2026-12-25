import { describe, expect, it } from "vitest";
import {
	aiderAdapter,
	readAiderScreen,
} from "../../../../services/attention/detector/adapters/aider";
import { resolveAdapter } from "../../../../services/attention/detector/adapters/index";
import { loadFrame } from "./load-frame";

const read = (name: string) => readAiderScreen(loadFrame("aider", name));

describe("aider adapter", () => {
	it("aider.confirm: an unanswered (Y)es/(N)o question on the last line is waiting", () => {
		const shell = read("confirm-run-shell");
		expect(shell).toMatchObject({ state: "waiting", rule: "aider.confirm" });
		expect(shell.detail).toMatch(/^Run shell command\? node /);
		expect(read("confirm-add-output").detail).toMatch(
			/^Add command output to the chat\?/,
		);
		expect(read("confirm-add-file").detail).toMatch(
			/^Add file to the chat\? \S/,
		);
		expect(read("confirm-resized")).toMatchObject({
			state: "waiting",
			rule: "aider.confirm",
		});
	});

	it("aider.spinner: the 'Waiting for <model>' spinner line is working", () => {
		expect(read("working-spinner")).toMatchObject({
			state: "working",
			rule: "aider.spinner",
		});
	});

	it("aider.turn-output: an answered question with the turn still running is working", () => {
		const frame = loadFrame("aider", "working-after-yes");
		expect(frame.lines.join("\n")).toMatch(/\[Yes\]: y/);
		expect(readAiderScreen(frame).state).toBe("working");
	});

	it("aider.idle-prompt: a rule and an empty prompt as the last lines is done", () => {
		for (const name of ["done-after-turn", "done-after-no"]) {
			expect(read(name), name).toMatchObject({
				state: "done",
				rule: "aider.idle-prompt",
			});
		}
	});

	it("aider.idle-prompt: an answered question higher up does not read as waiting", () => {
		const frame = loadFrame("aider", "done-after-no");
		expect(frame.lines.join("\n")).toMatch(/Run shell command\?.*\[Yes\]: n/);
		expect(readAiderScreen(frame).state).toBe("done");
	});

	it("aider.turn-error: a litellm error right above the prompt is failed", () => {
		const r = read("failed-api-error");
		expect(r).toMatchObject({ state: "failed", rule: "aider.turn-error" });
		expect(r.detail).toMatch(/^litellm\.\w+Error/);
	});

	it("reads nothing from an empty screen or a bare shell prompt", () => {
		const frame = loadFrame("aider", "working-spinner");
		const blank = frame.lines.map(() => "");
		expect(readAiderScreen({ ...frame, lines: blank }).state).toBe("unknown");
		const shell = [...blank];
		shell[0] = "> ";
		expect(
			readAiderScreen({ ...frame, lines: shell, cursorRow: 0 }).state,
		).toBe("unknown");
	});

	it("is resolved by binary name", () => {
		expect(resolveAdapter("aider --model sonnet")).toBe(aiderAdapter);
	});
});
