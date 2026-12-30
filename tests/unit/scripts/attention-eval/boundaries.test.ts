import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
	importsOf,
	sourceFiles,
	toolReferences,
} from "../../helpers/source-scan";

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
			expect(toolReferences(file, readFileSync(file, "utf8")), file).toEqual(
				[],
			);
		}
	}, 30_000);
});
