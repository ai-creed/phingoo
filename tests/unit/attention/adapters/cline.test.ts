import { describe, expect, it } from "vitest";
import {
	clineAdapter,
	readClineScreen,
} from "../../../../services/attention/detector/adapters/cline";
import { resolveAdapter } from "../../../../services/attention/detector/adapters/index";
import { loadFrame } from "./load-frame";

const read = (name: string) => readClineScreen(loadFrame("cline", name));

describe("Cline CLI adapter", () => {
	it("cline.permission: the approve/deny panel is waiting and names the command", () => {
		const r = read("permission-shell");
		expect(r).toMatchObject({ state: "waiting", rule: "cline.permission" });
		expect(r.detail).toMatch(/run_commands/);
		expect(read("permission-resized")).toMatchObject({
			state: "waiting",
			rule: "cline.permission",
		});
	});

	it("cline.spinner: 'Thinking... (esc to cancel)' as the last transcript line is working", () => {
		expect(read("working")).toMatchObject({
			state: "working",
			rule: "cline.spinner",
		});
		// After a denial the model is called again: still working.
		expect(read("working-after-deny").state).toBe("working");
	});

	it("cline.spinner: an answer that is still streaming keeps its spinner marker", () => {
		const frame = loadFrame("cline", "working-streaming");
		expect(frame.lines.join("\n")).not.toMatch(/esc to cancel/);
		expect(readClineScreen(frame)).toMatchObject({
			state: "working",
			rule: "cline.spinner",
		});
	});

	it("cline.turn-error: a '* Error: …' entry as the last transcript entry is failed", () => {
		const r = read("failed-api-error");
		expect(r).toMatchObject({ state: "failed", rule: "cline.turn-error" });
		expect(r.detail).toMatch(/^Error: /);
	});

	it("cline.idle-prompt: the input box with no spinner above it is done", () => {
		for (const name of ["done-after-turn"]) {
			expect(read(name), name).toMatchObject({
				state: "done",
				rule: "cline.idle-prompt",
			});
		}
	});

	it("reads nothing from an empty screen", () => {
		const frame = loadFrame("cline", "working");
		expect(
			readClineScreen({ ...frame, lines: frame.lines.map(() => "") }).state,
		).toBe("unknown");
	});

	it("is resolved by binary name and by terminal title", () => {
		expect(resolveAdapter("cline -i")).toBe(clineAdapter);
		expect(resolveAdapter(null, "Cline")).toBe(clineAdapter);
	});
});
