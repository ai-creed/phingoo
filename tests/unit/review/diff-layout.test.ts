import { describe, expect, it } from "vitest";
import {
	chooseDiffLayout,
	layoutAfterPresentation,
} from "../../../src/features/review/logic/diff-layout";

describe("diff-layout", () => {
	it("side by side from split asks for Full", () =>
		expect(chooseDiffLayout("side-by-side", "split")).toEqual({
			layout: "side-by-side",
			setFull: true,
		}));

	it("side by side in forced Full leaves the field alone", () =>
		expect(chooseDiffLayout("side-by-side", "forced-full")).toEqual({
			layout: "side-by-side",
			setFull: null,
		}));

	it("side by side in voluntary Full leaves the field alone", () =>
		expect(chooseDiffLayout("side-by-side", "full")).toEqual({
			layout: "side-by-side",
			setFull: null,
		}));

	it("unified never changes Full", () => {
		expect(chooseDiffLayout("unified", "full")).toEqual({
			layout: "unified",
			setFull: null,
		});
		expect(chooseDiffLayout("unified", "split")).toEqual({
			layout: "unified",
			setFull: null,
		});
	});

	it("returning to split resets to unified; Full keeps the layout", () => {
		expect(layoutAfterPresentation("side-by-side", "split")).toBe("unified");
		expect(layoutAfterPresentation("side-by-side", "full")).toBe(
			"side-by-side",
		);
		expect(layoutAfterPresentation("side-by-side", "forced-full")).toBe(
			"side-by-side",
		);
		expect(layoutAfterPresentation("unified", "full")).toBe("unified");
	});
});
