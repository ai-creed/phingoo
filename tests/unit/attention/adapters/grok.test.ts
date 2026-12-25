import { describe, expect, it } from "vitest";
import {
	grokAdapter,
	readGrokScreen,
} from "../../../../services/attention/detector/adapters/grok";
import { resolveAdapter } from "../../../../services/attention/detector/adapters/index";
import { loadFrame } from "./load-frame";

const read = (name: string) => readGrokScreen(loadFrame("grok", name));

describe("Grok CLI adapter", () => {
	it("grok.dialog: the numbered confirmation is waiting, also after a resize", () => {
		const r = read("permission-shell");
		expect(r).toMatchObject({ state: "waiting", rule: "grok.dialog" });
		expect(r.detail).toBe("Do you want to proceed with this operation?");
		expect(read("permission-resized")).toMatchObject({
			state: "waiting",
			rule: "grok.dialog",
		});
	});

	it("grok.spinner: '(1s · ↑ 821 tokens · esc to interrupt)' above the input box is working", () => {
		expect(read("working")).toMatchObject({
			state: "working",
			rule: "grok.spinner",
		});
	});

	it("grok.tool-result: a tool result as the last entry is working although no spinner is painted", () => {
		const frame = loadFrame("grok", "working-after-deny");
		expect(frame.lines.join("\n")).not.toMatch(/esc to interrupt/);
		expect(readGrokScreen(frame)).toMatchObject({
			state: "working",
			rule: "grok.tool-result",
		});
	});

	it("grok.idle-prompt: the input box under a finished or cancelled turn is done", () => {
		for (const name of [
			"done-after-turn",
			"done-after-cancel",
			"done-multi-tool",
		]) {
			expect(read(name), name).toMatchObject({
				state: "done",
				rule: "grok.idle-prompt",
			});
		}
	});

	it("grok.turn-error: 'Sorry, I encountered an error' as the last entry is failed", () => {
		const r = read("failed-api-error");
		expect(r).toMatchObject({ state: "failed", rule: "grok.turn-error" });
		expect(r.detail).toMatch(/Grok API error: \d{3}/);
	});

	it("reads nothing from an empty screen", () => {
		const frame = loadFrame("grok", "working");
		expect(
			readGrokScreen({ ...frame, lines: frame.lines.map(() => "") }).state,
		).toBe("unknown");
	});

	it("is resolved by binary name", () => {
		expect(resolveAdapter("grok")).toBe(grokAdapter);
	});
});
