import { describe, expect, it } from "vitest";
import { terminalThemeFor } from "../../../src/features/terminals/logic/terminal-themes";
import {
	contrast,
	hexToLinearRgb,
	mixLinear,
	parseThemeToken,
	themeColor,
	tokensCss as css,
	type ThemeName,
} from "./helpers/color-math";

describe.each(["dark", "light", "warm", "tui"] as const satisfies ThemeName[])(
	"%s",
	(theme) => {
		const a = Number(parseThemeToken(css, theme, "--viewer-dim-opacity"));
		const overlay = themeColor(css, theme, "--background");

		it("dim opacity is declared and at most 0.45", () => {
			expect(a).toBeGreaterThan(0);
			expect(a).toBeLessThanOrEqual(0.45);
		});

		it("terminal default text stays at 4.5:1 dimmed", () => {
			const t = terminalThemeFor(theme);
			expect(
				contrast(
					mixLinear(hexToLinearRgb(t.foreground!), overlay, a),
					mixLinear(hexToLinearRgb(t.background!), overlay, a),
				),
			).toBeGreaterThanOrEqual(4.5);
		});

		it("tab labels stay at 4.5:1 dimmed", () =>
			expect(
				contrast(
					mixLinear(themeColor(css, theme, "--foreground"), overlay, a),
					mixLinear(themeColor(css, theme, "--secondary"), overlay, a),
				),
			).toBeGreaterThanOrEqual(4.5));
	},
);
