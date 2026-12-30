import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { runtimeViolations, sourceFiles } from "../helpers/source-scan";

describe("attention runtime boundary", () => {
	it("runtime modules import only fs, path and local files", () => {
		const files = sourceFiles("services/attention");
		expect(files.length).toBeGreaterThan(10);
		for (const file of files) {
			expect(runtimeViolations(file, readFileSync(file, "utf8")), file).toEqual(
				[],
			);
		}
	});
});
