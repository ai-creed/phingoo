import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { terminalThemeFor } from "../../../src/features/terminals/logic/terminal-themes";
import {
	contrast,
	hexToLinearRgb,
	mixLinear,
	parseThemeToken,
	resolveThemeColor,
	ruleDeclaration,
	themeColor,
	tokensCss as css,
	type ThemeName,
} from "./helpers/color-math";

const terminalsCss = readFileSync(
	resolve(
		dirname(fileURLToPath(import.meta.url)),
		"../../../src/styles/modules/terminals.css",
	),
	"utf8",
);

function stripDeclaration(selector: string, property: string): string {
	const value = ruleDeclaration(terminalsCss, selector, property);
	if (value === undefined) throw new Error(`${selector} sets no ${property}`);
	return value;
}

const STRIP_SURFACE = stripDeclaration(".shell-companion-strip", "background");
const ACTIVE_TAB_SURFACE = stripDeclaration(
	'.shell-companion-tab[aria-selected="true"]',
	"background",
);
const LABEL_COLOR = stripDeclaration(".shell-companion-tab__label", "color");

describe.each(["dark", "light", "warm", "tui"] as const satisfies ThemeName[])(
	"%s",
	(theme) => {
		const a = Number(parseThemeToken(css, theme, "--viewer-dim-opacity"));
		const overlay = themeColor(css, theme, "--background");
		const dimmed = (color: ReturnType<typeof themeColor>) =>
			mixLinear(color, overlay, a);

		it("dim opacity is declared and at most 0.45", () => {
			expect(a).toBeGreaterThan(0);
			expect(a).toBeLessThanOrEqual(0.45);
		});

		it("terminal default text stays at 4.5:1 dimmed", () => {
			const t = terminalThemeFor(theme);
			expect(
				contrast(
					dimmed(hexToLinearRgb(t.foreground!)),
					dimmed(hexToLinearRgb(t.background!)),
				),
			).toBeGreaterThanOrEqual(4.5);
		});

		it.each([
			["inactive tab strip", STRIP_SURFACE],
			["active tab", ACTIVE_TAB_SURFACE],
		])(
			"tab labels on the %s surface stay at 4.5:1 dimmed",
			(_name, surface) => {
				const label = resolveThemeColor(css, theme, LABEL_COLOR);
				const ground = resolveThemeColor(css, theme, surface);
				expect(contrast(dimmed(label), dimmed(ground))).toBeGreaterThanOrEqual(
					4.5,
				);
			},
		);
	},
);
