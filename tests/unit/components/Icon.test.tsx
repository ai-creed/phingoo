import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { Icon, ICON_GLYPHS } from "../../../src/components/ui/icon";

describe("Icon registry", () => {
	it("includes git-branch and palette glyphs with fallbacks", () => {
		expect(ICON_GLYPHS["git-branch"]?.fallback).toBeTruthy();
		expect(ICON_GLYPHS["palette"]?.fallback).toBeTruthy();
	});

	it.each([
		["diff", 0xf440],
		["git-commit", 0xf417],
		["file-tree", 0xf0645],
		["list", 0xf03a],
		["expand", 0xf065],
		["columns", 0xf4b4],
		["table-columns", 0xf0db],
	])("%s maps to its code point", (name, cp) => {
		const glyph = ICON_GLYPHS[name as keyof typeof ICON_GLYPHS];
		expect(glyph.nf.codePointAt(0)).toBe(cp);
		expect(glyph.fallback).toBeTruthy();
	});

	it("renders a hidden text fallback for new icons", () => {
		const { container } = render(<Icon name="git-branch" />);
		expect(container.textContent).toContain(ICON_GLYPHS["git-branch"].fallback);
	});
});
