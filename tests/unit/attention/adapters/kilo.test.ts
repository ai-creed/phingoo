import { describe, expect, it } from "vitest";
import { resolveAdapter } from "../../../../services/attention/detector/adapters/index";
import {
	kiloAdapter,
	readKiloScreen,
} from "../../../../services/attention/detector/adapters/kilo";
import { loadFrame } from "./load-frame";

const read = (name: string) => readKiloScreen(loadFrame("kilo", name));

// Kilo CLI is an opencode fork and shares its reader; these are Kilo's own
// screens, so a drift between the two shows up here.
describe("Kilo CLI adapter", () => {
	it("kilo.dialog: the permission block is waiting, also after a resize", () => {
		const r = read("permission-shell");
		expect(r).toMatchObject({ state: "waiting", rule: "kilo.dialog" });
		expect(r.detail).toMatch(/\$ node /);
		expect(read("permission-resized")).toMatchObject({
			state: "waiting",
			rule: "kilo.dialog",
		});
	});

	it("kilo.interrupt-hint: 'esc interrupt' in the footer is working", () => {
		expect(read("working")).toMatchObject({
			state: "working",
			rule: "kilo.interrupt-hint",
		});
	});

	it("kilo.session-starting: an empty session view right after the first submit is working", () => {
		const frame = loadFrame("kilo", "starting-session");
		expect(frame.lines.join("\n")).not.toMatch(/esc interrupt/);
		expect(readKiloScreen(frame)).toMatchObject({
			state: "working",
			rule: "kilo.session-starting",
		});
	});

	it("kilo.idle-prompt: a finished or an interrupted turn is done", () => {
		for (const name of ["done-after-turn", "done-interrupted"]) {
			expect(read(name), name).toMatchObject({
				state: "done",
				rule: "kilo.idle-prompt",
			});
		}
	});

	it("kilo.turn-error: an error block closing the turn is failed", () => {
		const r = read("failed-api-error");
		expect(r).toMatchObject({ state: "failed", rule: "kilo.turn-error" });
		expect(r.detail).toMatch(/\S/);
	});

	it("is resolved by binary name and by terminal title", () => {
		expect(resolveAdapter("kilo")).toBe(kiloAdapter);
		expect(resolveAdapter(null, "Kilo CLI")).toBe(kiloAdapter);
	});
});
