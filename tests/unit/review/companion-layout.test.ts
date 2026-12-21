import { describe, expect, it } from "vitest";
import {
	clampViewerRatio,
	escAction,
	ratioFromPointer,
	resolveViewerPresentation,
} from "../../../src/features/review/logic/companion-layout";

describe("companion-layout", () => {
	it.each([
		[0.1, 0.3],
		[0.3, 0.3],
		[0.5, 0.5],
		[0.7, 0.7],
		[0.95, 0.7],
		[NaN, 0.5],
	])("clampViewerRatio(%s) = %s", (input, want) =>
		expect(clampViewerRatio(input)).toBe(want),
	);

	it("ratioFromPointer measures the viewer from the right edge and clamps", () => {
		expect(ratioFromPointer(100, 1000, 600)).toBe(0.5);
		expect(ratioFromPointer(100, 1000, 1050)).toBe(0.3);
		expect(ratioFromPointer(100, 1000, 150)).toBe(0.7);
	});

	it.each([
		[{ open: false, full: true, workAreaWidth: 1400 }, "closed"],
		[{ open: true, full: false, workAreaWidth: 1400 }, "split"],
		[{ open: true, full: true, workAreaWidth: 1400 }, "full"],
		[{ open: true, full: false, workAreaWidth: 879 }, "forced-full"],
		[{ open: true, full: true, workAreaWidth: 879 }, "forced-full"],
		[{ open: true, full: false, workAreaWidth: 880 }, "split"],
		[{ open: true, full: false, workAreaWidth: null }, "split"],
	])("resolveViewerPresentation(%o) = %s", (input, want) =>
		expect(resolveViewerPresentation(input)).toBe(want),
	);

	it("escAction", () => {
		expect(escAction("split")).toBe("close");
		expect(escAction("full")).toBe("exit-full");
		expect(escAction("forced-full")).toBe("close");
		expect(escAction("closed")).toBe("none");
	});
});
