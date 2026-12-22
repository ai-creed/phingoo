import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const css = readFileSync(
	resolve(
		dirname(fileURLToPath(import.meta.url)),
		"../../../src/styles/modules/terminals.css",
	),
	"utf8",
);

const LINK_CELL = 'span[style*="text-decoration: underline"]';

/** Declarations of every rule whose selector list mentions all of `parts`. */
function rulesMentioning(...parts: string[]): string[] {
	return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
		.filter(([, selector]) => parts.every((p) => selector.includes(p)))
		.map(([, , body]) => body);
}

describe("terminal link styling", () => {
	it("targets the inline underline xterm gives a hovered link, never the SGR underline classes", () => {
		expect(css).not.toMatch(/terminal-link-armed[^{]*xterm-underline/);
		expect(rulesMentioning("terminal-link-armed", LINK_CELL)).toHaveLength(1);
	});

	it("colours the link with --info only while armed", () => {
		const [armed] = rulesMentioning("terminal-link-armed", LINK_CELL);
		expect(armed).toContain("color: var(--info)");
		const plain = rulesMentioning(LINK_CELL).filter(
			(body) => !body.includes("color: var(--info)"),
		);
		expect(plain.join("")).not.toMatch(/(^|[\s;])color:/);
	});

	it("makes the plain-hover underline faint", () => {
		const [plain] = rulesMentioning(LINK_CELL).filter((body) =>
			body.includes("color-mix"),
		);
		expect(plain).toMatch(/text-decoration-color:\s*color-mix\(/);
	});

	// xterm writes the hovered cell's text-decoration shorthand (which resets
	// text-decoration-color) and any 24-bit colour inline, and an inline value
	// beats every stylesheet declaration that is not !important.
	it("marks the faint underline and the armed colour !important so they beat xterm's inline style", () => {
		const [plain] = rulesMentioning(LINK_CELL).filter((body) =>
			body.includes("color-mix"),
		);
		expect(plain).toMatch(
			/text-decoration-color:\s*color-mix\([^;]*\)\s*!important\s*;/,
		);
		const [armed] = rulesMentioning("terminal-link-armed", LINK_CELL);
		expect(armed).toMatch(/(^|[\s;])color:\s*var\(--info\)\s*!important\s*;/);
	});
});
