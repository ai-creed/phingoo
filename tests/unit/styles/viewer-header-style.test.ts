import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
	contrast,
	listedRuleBodies,
	listedRuleDeclaration,
	mixSrgb,
	resolveThemeColor,
	tokensCss as css,
	type LinearRgb,
	type ThemeName,
} from "./helpers/color-math";

const reviewCss = readFileSync(
	resolve(
		dirname(fileURLToPath(import.meta.url)),
		"../../../src/styles/modules/review.css",
	),
	"utf8",
);

const THEMES = ["dark", "light", "warm", "tui"] as const satisfies ThemeName[];

// The header rows sit on --secondary; the picker dropdown and the state
// actions sit on --popover.
const HOVER_TARGETS = [
	{
		name: "mode tab",
		hover: ".shell-viewer-header__tab:hover:not(:disabled)",
		base: ".shell-viewer-header__tab",
		surfaces: ["var(--secondary)", "var(--popover)"],
	},
	{
		name: "header button",
		hover: ".shell-viewer-header__button:hover:not(:disabled)",
		base: ".shell-viewer-header__button",
		surfaces: ["var(--secondary)", "var(--popover)"],
	},
	{
		name: "picker row",
		hover: ".shell-viewer-picker__row:hover",
		base: ".shell-viewer-picker__row",
		surfaces: ["var(--popover)"],
	},
];

function hoverFill(
	declaration: string,
	theme: ThemeName,
	surface: LinearRgb,
): LinearRgb {
	const mixed = declaration.match(
		/^color-mix\(\s*in srgb,\s*(var\(--[\w-]+\))\s+([\d.]+)%,\s*transparent\s*\)$/,
	);
	if (mixed) {
		return mixSrgb(
			surface,
			resolveThemeColor(css, theme, mixed[1]!),
			Number(mixed[2]) / 100,
		);
	}
	return resolveThemeColor(css, theme, declaration);
}

describe.each(THEMES)("viewer header hover, %s", (theme) => {
	describe.each(HOVER_TARGETS)("$name", (target) => {
		const fillDeclaration = listedRuleDeclaration(
			reviewCss,
			target.hover,
			"background",
		);
		const labelDeclaration =
			listedRuleDeclaration(reviewCss, target.hover, "color") ??
			listedRuleDeclaration(reviewCss, target.base, "color");

		it("declares a hover fill and a label colour", () => {
			expect(fillDeclaration).toBeDefined();
			expect(labelDeclaration).toBeDefined();
		});

		it.each(target.surfaces)("keeps the label at 4.5:1 on %s", (surface) => {
			const ground = resolveThemeColor(css, theme, surface);
			const fill = hoverFill(fillDeclaration!, theme, ground);
			const label = resolveThemeColor(css, theme, labelDeclaration!);
			expect(contrast(label, fill)).toBeGreaterThanOrEqual(4.5);
		});

		it.each(target.surfaces)("shows a change from %s", (surface) => {
			const ground = resolveThemeColor(css, theme, surface);
			const fill = hoverFill(fillDeclaration!, theme, ground);
			expect(contrast(fill, ground)).toBeGreaterThanOrEqual(1.1);
		});
	});
});

describe("viewer header focus ring", () => {
	const CONTROLS = [
		".shell-viewer-header__tab",
		".shell-viewer-header__button",
		".shell-viewer-picker__label",
		".shell-viewer-picker__row",
	];

	it.each(CONTROLS)("%s has a token :focus-visible outline", (control) => {
		const selector = `${control}:focus-visible`;
		const outline = listedRuleDeclaration(reviewCss, selector, "outline");
		expect(outline, `${selector} sets an outline`).toBeDefined();
		expect(outline).toMatch(/\bsolid\b/);
		expect(outline).not.toMatch(/\bauto\b/);
		expect(outline).toMatch(/var\(--[\w-]+\)/);
		expect(outline).not.toMatch(/#[\da-f]{3,6}\b|rgba?\(|oklch\(/i);
	});

	it.each(CONTROLS)("no %s rule falls back to outline: auto", (control) => {
		const bodies = [
			...listedRuleBodies(reviewCss, control),
			...listedRuleBodies(reviewCss, `${control}:focus-visible`),
		];
		for (const body of bodies) expect(body).not.toMatch(/outline:[^;]*auto/);
	});
});

describe("viewer header layout", () => {
	it("keeps each row on one line", () => {
		const wrap = listedRuleDeclaration(
			reviewCss,
			".shell-viewer-header__row",
			"flex-wrap",
		);
		expect(wrap === undefined || wrap === "nowrap").toBe(true);
	});

	it.each([
		".shell-viewer-header__progress",
		".shell-viewer-header__counter",
		".shell-viewer-header__segment",
		'.shell-viewer-header__button[data-testid="viewer-diff-side"]',
		'[data-testid="viewer-diff-side"]',
	])("no narrow tier hides %s (spec section 3 row content)", (selector) => {
		for (const body of listedRuleBodies(reviewCss, selector)) {
			expect(body).not.toMatch(/display:\s*none/);
		}
	});

	const hidingSelectors = [
		...reviewCss
			.replace(/\/\*[\s\S]*?\*\//g, "")
			.matchAll(/([^{}]+)\{([^{}]*display:\s*none[^{}]*)\}/g),
	].flatMap((m) => m[1]!.split(",").map((s) => s.trim()));

	it("hides Unified only inside a split, never in Full or forced Full", () => {
		const unified = hidingSelectors.filter((s) =>
			s.includes("viewer-diff-unified"),
		);
		for (const selector of unified) {
			expect(selector).toContain('[data-presentation="split"]');
		}
	});

	// Only Changes shows the n/m viewed count that repeats the total.
	it("hides the Changes tab count only in Changes mode", () => {
		const count = hidingSelectors.filter((s) =>
			s.includes("shell-viewer-header__count"),
		);
		expect(count.length).toBeGreaterThan(0);
		for (const selector of count) {
			expect(selector).toContain('[data-mode="changes"]');
		}
	});

	it("lets the picker shrink instead of forcing a wrap basis", () => {
		const flex = listedRuleDeclaration(
			reviewCss,
			".shell-viewer-picker",
			"flex",
		);
		expect(flex).toBeDefined();
		expect(flex).not.toMatch(/rem|px/);
	});
});
