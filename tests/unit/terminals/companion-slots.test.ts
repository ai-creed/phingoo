import { describe, expect, it } from "vitest";
import {
	companionTabs,
	resolveCompanionSlot,
} from "../../../src/features/terminals/logic/companion-slots";

describe("resolveCompanionSlot", () => {
	it("uses the active process when it is in a slot", () =>
		expect(resolveCompanionSlot(["a", null, "b"], "b")).toEqual({
			processId: "b",
			slotIndex: 2,
		}));

	it("falls back to the first slot holding a process", () => {
		expect(resolveCompanionSlot([null, "a", "b"], null)).toEqual({
			processId: "a",
			slotIndex: 1,
		});
		expect(resolveCompanionSlot([null, "a", "b"], "gone")).toEqual({
			processId: "a",
			slotIndex: 1,
		});
	});

	it("returns null when no slot holds a process", () =>
		expect(resolveCompanionSlot([null, null], "x")).toBeNull());
});

describe("companionTabs", () => {
	it("tabs follow slot order and skip empty slots", () =>
		expect(companionTabs(["b", null, "a"])).toEqual([
			{ processId: "b", slotIndex: 0 },
			{ processId: "a", slotIndex: 2 },
		]));
});
