import { describe, expect, it } from "vitest";
import { peekTopRow } from "../../../../src/features/auto-runs/logic/peek-window.js";

describe("peekTopRow", () => {
	it.each([
		[38, 40, 29],
		[3, 40, 0],
		[-1, 40, 0],
		[9, 40, 0],
		[10, 40, 1],
		[39, 40, 30],
		[4, 5, 0],
	])("peekTopRow(%i, %i) is %i", (lowest, rows, top) => {
		expect(peekTopRow(lowest, rows)).toBe(top);
	});
});
