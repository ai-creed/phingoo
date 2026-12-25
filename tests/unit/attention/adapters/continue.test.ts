import { describe, expect, it } from "vitest";
import {
	continueAdapter,
	readContinueScreen,
} from "../../../../services/attention/detector/adapters/continue";
import { resolveAdapter } from "../../../../services/attention/detector/adapters/index";
import { loadFrame } from "./load-frame";

const read = (name: string) => readContinueScreen(loadFrame("continue", name));

describe("Continue CLI adapter", () => {
	it("continue.permission: the 'Would you like to continue?' box is waiting and names the tool call", () => {
		const frame = loadFrame("continue", "permission-shell");
		// The turn's spinner is still painted above the dialog.
		expect(frame.lines.join("\n")).toMatch(/esc to interrupt/);
		const r = readContinueScreen(frame);
		expect(r).toMatchObject({ state: "waiting", rule: "continue.permission" });
		expect(r.detail).toMatch(/^Bash\(.+\): Would you like to continue\?$/);
	});

	it("continue.spinner: '( 7s • esc to interrupt )' above the input box is working", () => {
		for (const name of ["working", "working-after-approve"]) {
			expect(read(name), name).toMatchObject({
				state: "working",
				rule: "continue.spinner",
			});
		}
	});

	it("continue.idle-prompt: the input box with no spinner above it is done", () => {
		for (const name of [
			"done-after-turn",
			"done-after-deny",
			"done-after-cancel",
			"done-multi-tool",
		]) {
			expect(read(name), name).toMatchObject({
				state: "done",
				rule: "continue.idle-prompt",
			});
		}
	});

	it("continue.turn-error: an 'Error: …' block as the last thing above the input box is failed", () => {
		const r = read("failed-api-error");
		expect(r).toMatchObject({ state: "failed", rule: "continue.turn-error" });
		expect(r.detail).toMatch(/^Error: 401 /);
	});

	it("reads nothing from an empty screen", () => {
		const frame = loadFrame("continue", "working");
		expect(
			readContinueScreen({ ...frame, lines: frame.lines.map(() => "") }).state,
		).toBe("unknown");
	});

	it("is resolved by its binary name, cn", () => {
		expect(resolveAdapter("cn --config ./config.yaml")).toBe(continueAdapter);
	});
});
