import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { importsOf, sourceFiles } from "../../helpers/source-scan";

describe("evaluation tooling boundary", () => {
	it("sees every kind of import", () => {
		expect(
			importsOf(
				[
					'import a from "a";',
					'export * from "b";',
					'const c = await import("c");',
					'const d = require("d");',
					'import "e";',
				].join("\n"),
			),
		).toEqual(["a", "b", "c", "d", "e"]);
	});

	it("the app never imports the evaluation tools", () => {
		const files = sourceFiles("electron", "services", "shared", "src");
		expect(files.length).toBeGreaterThan(100);
		for (const file of files) {
			const source = readFileSync(file, "utf8");
			for (const spec of importsOf(source)) {
				expect(resolve(dirname(file), spec), file).not.toContain(
					"/scripts/attention-eval",
				);
			}
			// No path built from a string either; `<userData>/attention-eval`,
			// the capture folder, stays allowed.
			expect(source, file).not.toMatch(
				/scripts(?:\/|["'`]\s*,\s*["'`])attention-eval/,
			);
		}
	});
});
