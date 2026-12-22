import { describe, expect, it } from "vitest";
import { pickHunkLine } from "../../../src/features/review/logic/hunk-reveal";

const hk = (s: number, e: number) => ({
	modifiedStartLineNumber: s,
	modifiedEndLineNumber: e,
});
// hk(40, 0): lines deleted after line 40
const h = [hk(10, 14), hk(40, 0), hk(80, 90)];

describe("pickHunkLine", () => {
	it("a leading deletion anchors at line 1", () => {
		expect(pickHunkLine([hk(0, 0), hk(30, 31)], 2)).toBe(1);
		expect(pickHunkLine([hk(0, 0)], null)).toBe(1);
	});
	it("holds the line", () => expect(pickHunkLine(h, 12)).toBe(10));
	it("nearest when none holds it", () => {
		expect(pickHunkLine(h, 30)).toBe(40);
		expect(pickHunkLine(h, 20)).toBe(10);
		expect(pickHunkLine(h, 500)).toBe(80);
	});
	it("first hunk without a line", () => expect(pickHunkLine(h, null)).toBe(10));
	it("null with no hunks", () => expect(pickHunkLine([], 5)).toBeNull());
});
