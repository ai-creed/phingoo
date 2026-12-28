import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "../../../..");

function sourceFiles(...folders: string[]): string[] {
	return folders.flatMap((folder) =>
		readdirSync(join(ROOT, folder), { recursive: true, withFileTypes: true })
			.filter((e) => e.isFile() && /\.(?:[cm]?[jt]sx?)$/.test(e.name))
			.map((e) => join(e.parentPath, e.name)),
	);
}

/** Static, dynamic, `require` and re-export specifiers. */
function importsOf(source: string): string[] {
	return ts
		.preProcessFile(source, true, true)
		.importedFiles.map((f) => f.fileName);
}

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
