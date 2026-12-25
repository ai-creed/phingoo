import { describe, expect, it } from "vitest";
import { resolveAdapter } from "../../../../services/attention/detector/adapters/index";
import {
	opencodeAdapter,
	readOpencodeScreen,
} from "../../../../services/attention/detector/adapters/opencode";
import { loadFrame } from "./load-frame";

const read = (name: string) => readOpencodeScreen(loadFrame("opencode", name));

describe("opencode adapter", () => {
	it("opencode.dialog: the permission block is waiting and names the command", () => {
		const r = read("permission-shell");
		expect(r.state).toBe("waiting");
		expect(r.rule).toBe("opencode.dialog");
		expect(r.detail).toMatch(/Permission required/);
		expect(r.detail).toMatch(/\$ node /);
	});

	it("opencode.dialog: same block on the older 1.18 line and after a resize", () => {
		expect(read("permission-shell-1.18")).toMatchObject({
			state: "waiting",
			rule: "opencode.dialog",
		});
		expect(read("permission-resized")).toMatchObject({
			state: "waiting",
			rule: "opencode.dialog",
		});
	});

	it("opencode.interrupt-hint: the footer's 'esc interrupt' is working", () => {
		expect(read("working-thinking")).toMatchObject({
			state: "working",
			rule: "opencode.interrupt-hint",
		});
		expect(read("working-after-approve").state).toBe("working");
	});

	it("opencode.idle-prompt: input box plus footer without the hint is done", () => {
		for (const name of [
			"home-idle",
			"done-after-turn",
			"done-multi-tool",
			"done-after-deny",
			"done-interrupted",
		]) {
			expect(read(name), name).toMatchObject({
				state: "done",
				rule: "opencode.idle-prompt",
			});
		}
	});

	it("opencode.idle-prompt: an answer that quotes dialog text stays done", () => {
		const frame = loadFrame("opencode", "done-decoy-text");
		expect(frame.lines.join("\n")).toMatch(
			/y\/n|Allow once|Press Enter|esc to interrupt/i,
		);
		expect(readOpencodeScreen(frame).state).toBe("done");
	});

	it("opencode.turn-error: an error block under the prompt with no finished turn is failed", () => {
		const r = read("failed-api-error");
		expect(r.state).toBe("failed");
		expect(r.rule).toBe("opencode.turn-error");
		expect(r.detail).toMatch(/\S/);
	});

	it("reads nothing from an empty screen", () => {
		const frame = loadFrame("opencode", "home-idle");
		expect(
			readOpencodeScreen({ ...frame, lines: frame.lines.map(() => "") }).state,
		).toBe("unknown");
	});

	it("is resolved by binary name and by terminal title", () => {
		expect(resolveAdapter("opencode")).toBe(opencodeAdapter);
		expect(resolveAdapter("/usr/local/bin/opencode run")).toBe(opencodeAdapter);
		expect(resolveAdapter(null, "OC | Fix the tests")).toBe(opencodeAdapter);
		expect(resolveAdapter("opencode-helper")).not.toBe(opencodeAdapter);
	});
});
