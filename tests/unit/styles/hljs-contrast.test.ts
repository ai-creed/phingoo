import { describe, expect, it } from "vitest";
import { contrast, tokensCss as css } from "./helpers/color-math";

// ── tokens.css block extraction (brace-matched, tolerates nesting) ──

function themeBlock(selector: string): string {
	const start = css.indexOf(`${selector} {`);
	expect(start, `${selector} block present`).toBeGreaterThanOrEqual(0);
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

function tokenValue(block: string, name: string): string {
	const m = block.match(new RegExp(`${name}:\\s*([^;]+);`));
	expect(m, `${name} defined`).not.toBeNull();
	return m![1].trim();
}

const FG_VARS = [
	"--hljs-fg",
	"--hljs-comment",
	"--hljs-keyword",
	"--hljs-entity",
	"--hljs-constant",
	"--hljs-string",
	"--hljs-builtin",
	"--hljs-name",
	"--hljs-section",
	"--hljs-bullet",
] as const;

const THEMES = [
	":root",
	'[data-theme="light"]',
	'[data-theme="warm"]',
	'[data-theme="tui"]',
] as const;

describe("hljs token contrast (spec D17: every foreground ≥ 4.5:1)", () => {
	for (const theme of THEMES) {
		describe(theme, () => {
			const block = themeBlock(theme);
			const popover = tokenValue(block, "--popover");

			it("uses literal color values only (no var() indirection)", () => {
				for (const name of [
					...FG_VARS,
					"--hljs-addition-fg",
					"--hljs-addition-bg",
					"--hljs-deletion-fg",
					"--hljs-deletion-bg",
				]) {
					expect(tokenValue(block, name)).not.toContain("var(");
				}
			});

			for (const name of FG_VARS) {
				it(`${name} clears 4.5:1 on the code background (--popover)`, () => {
					const ratio = contrast(tokenValue(block, name), popover);
					expect(
						ratio,
						`${theme} ${name} = ${tokenValue(block, name)} on ${popover} → ${ratio.toFixed(2)}:1`,
					).toBeGreaterThanOrEqual(4.5);
				});
			}

			it("addition/deletion foregrounds clear 4.5:1 on their own backgrounds", () => {
				expect(
					contrast(
						tokenValue(block, "--hljs-addition-fg"),
						tokenValue(block, "--hljs-addition-bg"),
					),
				).toBeGreaterThanOrEqual(4.5);
				expect(
					contrast(
						tokenValue(block, "--hljs-deletion-fg"),
						tokenValue(block, "--hljs-deletion-bg"),
					),
				).toBeGreaterThanOrEqual(4.5);
			});
		});
	}
});
