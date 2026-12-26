import { describe, expect, it } from "vitest";
import {
	crushAdapter,
	readCrushScreen,
} from "../../../../services/attention/detector/adapters/crush";
import { resolveAdapter } from "../../../../services/attention/detector/adapters/index";
import { loadFrame } from "./load-frame";

const read = (name: string) => readCrushScreen(loadFrame("crush", name));

describe("Crush adapter", () => {
	it("crush.init-dialog: the first-run 'initialize this project?' page is waiting", () => {
		expect(read("init-dialog")).toMatchObject({
			state: "waiting",
			rule: "crush.init-dialog",
		});
	});

	it("crush.permission: the 'Permission Required' box is waiting and names the tool", () => {
		const r = read("permission-shell");
		expect(r).toMatchObject({ state: "waiting", rule: "crush.permission" });
		expect(r.detail).toMatch(/Tool bash/);
		// Same dialog after the window was resized mid-wait.
		expect(read("permission-resized")).toMatchObject({
			state: "waiting",
			rule: "crush.permission",
		});
	});

	it("crush.cancel-hint: 'esc cancel' in the status line is working", () => {
		expect(read("working")).toMatchObject({
			state: "working",
			rule: "crush.cancel-hint",
		});
	});

	it("crush.idle-status: the idle status line is done", () => {
		for (const name of [
			"done-after-turn",
			"done-after-deny",
			"done-after-cancel",
		]) {
			expect(read(name), name).toMatchObject({
				state: "done",
				rule: "crush.idle-status",
			});
		}
	});

	it("crush.turn-error / crush.status-error: an ERROR left in the chat is failed", () => {
		const settled = read("failed-api-error");
		expect(settled.state).toBe("failed");
		expect(settled.rule).toBe("crush.turn-error");
		expect(settled.detail).toMatch(/\S/);
		expect(read("failed-status-line").state).toBe("failed");
	});

	it("reads nothing from an empty screen", () => {
		const frame = loadFrame("crush", "working");
		expect(
			readCrushScreen({ ...frame, lines: frame.lines.map(() => "") }).state,
		).toBe("unknown");
	});

	it("is resolved by binary name and by terminal title", () => {
		expect(resolveAdapter("crush")).toBe(crushAdapter);
		expect(resolveAdapter(null, "crush /home/me/project")).toBe(crushAdapter);
	});
});
