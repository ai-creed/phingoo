import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
	parseThemeToken,
	tokensCss as css,
	type ThemeName,
} from "./helpers/color-math";

const modules = resolve(
	dirname(fileURLToPath(import.meta.url)),
	"../../../src/styles/modules",
);

describe("viewer tokens", () => {
	it("each theme declares the edge shadow colour", () => {
		const black = "rgb(0 0 0 / 60%)";
		for (const theme of ["dark", "warm", "tui"] as ThemeName[]) {
			expect(parseThemeToken(css, theme, "--viewer-edge-shadow"), theme).toBe(
				black,
			);
		}
		const foreground = parseThemeToken(css, "light", "--foreground")!;
		expect(parseThemeToken(css, "light", "--viewer-edge-shadow")).toBe(
			foreground.replace(/\)$/, " / 22%)"),
		);
	});

	it("each theme declares the dim opacity", () => {
		for (const theme of ["dark", "warm", "tui", "light"] as ThemeName[]) {
			expect(
				parseThemeToken(css, theme, "--viewer-dim-opacity"),
				theme,
			).toBeDefined();
		}
	});

	it("tab strip labels use --foreground", () => {
		const terminals = readFileSync(resolve(modules, "terminals.css"), "utf8");
		const rule = terminals.match(/\.shell-companion-tab__label\s*\{([^}]*)\}/);
		expect(rule?.[1]).toMatch(/color:\s*var\(--foreground\)/);
	});
});
