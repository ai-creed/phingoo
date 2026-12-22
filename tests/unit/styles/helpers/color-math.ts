import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type LinearRgb = [number, number, number];
export type ColorInput = string | LinearRgb;
export type ThemeName = "dark" | "light" | "warm" | "tui";

export const tokensCss = readFileSync(
	resolve(
		dirname(fileURLToPath(import.meta.url)),
		"../../../../src/styles/tokens.css",
	),
	"utf8",
);

export function srgbToLinear(c: number): number {
	return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function hexToLinearRgb(hex: string): LinearRgb {
	const h = hex.replace("#", "");
	const full =
		h.length === 3
			? h
					.split("")
					.map((ch) => ch + ch)
					.join("")
			: h;
	const n = parseInt(full, 16);
	return [
		srgbToLinear(((n >> 16) & 255) / 255),
		srgbToLinear(((n >> 8) & 255) / 255),
		srgbToLinear((n & 255) / 255),
	];
}

// OKLCH → linear sRGB (standard OKLab matrices, Björn Ottosson).
export function oklchToLinearRgb(
	l: number,
	c: number,
	hDeg: number,
): LinearRgb {
	const hRad = (hDeg * Math.PI) / 180;
	const a = c * Math.cos(hRad);
	const b = c * Math.sin(hRad);
	const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
	const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
	const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
	const clamp = (v: number) => Math.min(1, Math.max(0, v));
	return [
		clamp(4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_),
		clamp(-1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_),
		clamp(-0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_),
	];
}

function toLinearRgb(value: ColorInput): LinearRgb {
	if (typeof value !== "string") return value;
	const oklch = value.match(/^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)$/);
	if (oklch)
		return oklchToLinearRgb(
			Number(oklch[1]),
			Number(oklch[2]),
			Number(oklch[3]),
		);
	if (!/^#([\da-f]{3}|[\da-f]{6})$/i.test(value))
		throw new Error(`Unsupported colour value: ${value}`);
	return hexToLinearRgb(value);
}

export function luminance(value: ColorInput): number {
	const [r, g, b] = toLinearRgb(value);
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(fg: ColorInput, bg: ColorInput): number {
	const [hi, lo] = [luminance(fg), luminance(bg)].sort((x, y) => y - x);
	return (hi + 0.05) / (lo + 0.05);
}

/**
 * Composites `overlay` at `alpha` over `color` in linear RGB, the method of
 * theme-wcag-aa-spec.md section 2 that the viewer spec's dim numbers use.
 */
export function mixLinear(
	color: LinearRgb,
	overlay: LinearRgb,
	alpha: number,
): LinearRgb {
	const mix = (c: number, o: number) => c * (1 - alpha) + o * alpha;
	return [
		mix(color[0], overlay[0]),
		mix(color[1], overlay[1]),
		mix(color[2], overlay[2]),
	];
}

function linearToSrgb(c: number): number {
	return c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;
}

/**
 * Composites `overlay` at `alpha` over `color` the way a browser blends
 * `color-mix(in srgb, <overlay> N%, transparent)` on a surface: per channel in
 * gamma-encoded sRGB, not in linear light.
 */
export function mixSrgb(
	color: LinearRgb,
	overlay: LinearRgb,
	alpha: number,
): LinearRgb {
	const mix = (c: number, o: number) =>
		srgbToLinear(linearToSrgb(c) * (1 - alpha) + linearToSrgb(o) * alpha);
	return [
		mix(color[0], overlay[0]),
		mix(color[1], overlay[1]),
		mix(color[2], overlay[2]),
	];
}

const THEME_SELECTORS: Record<ThemeName, string> = {
	dark: ":root",
	light: '[data-theme="light"]',
	warm: '[data-theme="warm"]',
	tui: '[data-theme="tui"]',
};

// Brace-matched so a nested block inside a theme does not end it early.
function themeBlock(css: string, theme: ThemeName): string {
	const selector = THEME_SELECTORS[theme];
	const start = css.indexOf(`${selector} {`);
	if (start < 0) throw new Error(`${selector} block not found`);
	let i = css.indexOf("{", start);
	const open = i;
	let depth = 0;
	for (; i < css.length; i++) {
		if (css[i] === "{") depth++;
		else if (css[i] === "}") {
			depth--;
			if (depth === 0) break;
		}
	}
	return css.slice(open + 1, i);
}

/** The raw value a theme's own block declares for `name`, or undefined. */
export function parseThemeToken(
	css: string,
	theme: ThemeName,
	name: string,
): string | undefined {
	const m = themeBlock(css, theme).match(
		new RegExp(`(?:^|[\\s;{])${name}:\\s*([^;]+);`),
	);
	return m?.[1]?.trim();
}

/**
 * Resolves a token or a `var(--x)` chain to a colour for a theme: the theme's
 * own block first, then the `:root` default, as the cascade would.
 */
export function resolveThemeColor(
	css: string,
	theme: ThemeName,
	valueOrName: string,
): LinearRgb {
	let value = valueOrName.trim();
	for (let depth = 0; depth < 8; depth++) {
		const ref = value.match(/^var\(\s*(--[\w-]+)\s*\)$/);
		if (!ref) return toLinearRgb(value);
		const next =
			parseThemeToken(css, theme, ref[1]!) ??
			parseThemeToken(css, "dark", ref[1]!);
		if (next === undefined) throw new Error(`${ref[1]} not declared`);
		value = next;
	}
	throw new Error(`var() chain too deep: ${valueOrName}`);
}

/** The value a rule with exactly this selector gives `property`, or undefined. */
export function ruleDeclaration(
	source: string,
	selector: string,
	property: string,
): string | undefined {
	const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const rule = source.match(
		new RegExp(`(?:^|[}\\s])${escaped}\\s*\\{([^}]*)\\}`, "m"),
	);
	return rule?.[1]
		?.match(new RegExp(`(?:^|[\\s;])${property}:\\s*([^;]+);`))?.[1]
		?.trim();
}

/**
 * Every declaration block whose comma-separated selector list names exactly
 * `selector`, in source order. Unlike `ruleDeclaration` it finds grouped rules.
 */
export function listedRuleBodies(source: string, selector: string): string[] {
	const bodies: string[] = [];
	const rule = /([^{}]+)\{([^{}]*)\}/g;
	const bare = source.replace(/\/\*[\s\S]*?\*\//g, "");
	for (const match of bare.matchAll(rule)) {
		const selectors = match[1]!.split(",").map((s) => s.trim());
		if (selectors.includes(selector)) bodies.push(match[2]!);
	}
	return bodies;
}

/** The last value any listed rule for `selector` gives `property`. */
export function listedRuleDeclaration(
	source: string,
	selector: string,
	property: string,
): string | undefined {
	const pattern = new RegExp(`(?:^|[\\s;])${property}:\\s*([^;]+?)\\s*(?:;|$)`);
	return listedRuleBodies(source, selector)
		.map((body) => body.match(pattern)?.[1])
		.filter((value): value is string => value !== undefined)
		.at(-1);
}

export function themeColor(
	css: string,
	theme: ThemeName,
	name: string,
): LinearRgb {
	const value = parseThemeToken(css, theme, name);
	if (value === undefined) throw new Error(`${name} not set in ${theme}`);
	return toLinearRgb(value);
}
