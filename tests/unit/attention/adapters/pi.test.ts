import { describe, expect, it } from "vitest";
import { resolveAdapter } from "../../../../services/attention/detector/adapters/index";
import {
	piAdapter,
	readPiScreen,
} from "../../../../services/attention/detector/adapters/pi";
import { loadFrame } from "./load-frame";

const read = (name: string) => readPiScreen(loadFrame("pi", name));

describe("pi adapter", () => {
	it("pi.spinner: '⠸ Working...' as the last line above the input is working", () => {
		expect(read("working")).toMatchObject({
			state: "working",
			rule: "pi.spinner",
		});
	});

	it("pi.idle-prompt: the input with no spinner above it is done", () => {
		for (const name of ["done-after-turn", "done-after-cancel"]) {
			expect(read(name), name).toMatchObject({
				state: "done",
				rule: "pi.idle-prompt",
			});
		}
	});

	it("pi.idle-prompt: tool output full of dialog wording is still done, never waiting", () => {
		const frame = loadFrame("pi", "done-decoy-tool-output");
		const text = frame.lines.join("\n");
		expect(text).toMatch(/Do you want to proceed\? \(y\/n\)/);
		expect(text).toMatch(/esc to interrupt/);
		expect(readPiScreen(frame)).toMatchObject({
			state: "done",
			rule: "pi.idle-prompt",
		});
	});

	it("pi.turn-error: 'Error: 403 …' as the last block above the input is failed", () => {
		const r = read("failed-api-error");
		expect(r).toMatchObject({ state: "failed", rule: "pi.turn-error" });
		expect(r.detail).toMatch(/^Error: \d{3} /);
	});

	it("reads nothing from an empty screen", () => {
		const frame = loadFrame("pi", "working");
		expect(
			readPiScreen({ ...frame, lines: frame.lines.map(() => "") }).state,
		).toBe("unknown");
	});

	it("is resolved by binary name", () => {
		expect(resolveAdapter("pi --provider anthropic")).toBe(piAdapter);
	});
});
