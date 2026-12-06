import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { nodeMigrationFs } from "../../../../../services/platform/legacy-migration/migration-fs";

describe("nodeMigrationFs.createExclusive", () => {
	it("writes full content to a new path and leaves no temp files", () => {
		const dir = mkdtempSync(join(tmpdir(), "mfs-"));
		const p = join(dir, "f");
		nodeMigrationFs.createExclusive(p, "hello");
		expect(readFileSync(p, "utf8")).toBe("hello");
		expect(readdirSync(dir)).toEqual(["f"]);
	});

	it("throws EEXIST on an existing path, keeping content and leaving no temp files", () => {
		const dir = mkdtempSync(join(tmpdir(), "mfs-"));
		const p = join(dir, "f");
		writeFileSync(p, "orig");
		expect(() => nodeMigrationFs.createExclusive(p, "new")).toThrow(
			expect.objectContaining({ code: "EEXIST" }),
		);
		expect(readFileSync(p, "utf8")).toBe("orig");
		expect(readdirSync(dir)).toEqual(["f"]);
	});
});
