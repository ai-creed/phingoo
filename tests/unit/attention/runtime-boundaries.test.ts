import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { importsOf, sourceFiles } from "../helpers/source-scan";

const LOCAL_ONLY = /^(\.|node:fs$|node:fs\/promises$|node:path$)/;
const CAPTURE_STORE =
	/^(\.|node:fs$|node:fs\/promises$|node:path$|better-sqlite3$)/;

describe("attention runtime boundary", () => {
	it("runtime modules import only fs, path and local files", () => {
		const files = sourceFiles("services/attention");
		expect(files.length).toBeGreaterThan(10);
		for (const file of files) {
			const source = readFileSync(file, "utf8");
			const allowed = file.endsWith("shadow/capture-store.ts")
				? CAPTURE_STORE
				: LOCAL_ONLY;
			for (const spec of importsOf(source)) {
				expect(spec, file).toMatch(allowed);
			}
			expect(source, file).not.toMatch(/\bfetch\(|child_process|\beval\(/);
		}
	});
});
