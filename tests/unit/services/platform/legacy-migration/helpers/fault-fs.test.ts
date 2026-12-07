import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { nodeMigrationFs } from "../../../../../../services/platform/legacy-migration/migration-fs";
import { faultFs } from "./fault-fs";

describe("faultFs", () => {
	it("records mutating ops and dies after k of them", () => {
		const root = mkdtempSync(join(tmpdir(), "fault-fs-"));
		const fs = faultFs(nodeMigrationFs, { dieAfter: 2 });
		fs.mkdirp(join(root, "a"));
		expect(fs.exists(join(root, "a"))).toBe(true);
		fs.mkdirp(join(root, "b"));
		expect(() => fs.exists(root)).toThrow("simulated crash");
		expect(() => fs.mkdirp(join(root, "c"))).toThrow("simulated crash");
		expect(fs.ops).toEqual([
			`mkdirp ${join(root, "a")}`,
			`mkdirp ${join(root, "b")}`,
		]);
	});

	it("never dies without dieAfter", () => {
		const root = mkdtempSync(join(tmpdir(), "fault-fs-"));
		const fs = faultFs(nodeMigrationFs, {});
		for (let i = 0; i < 5; i++) fs.mkdirp(join(root, String(i)));
		expect(fs.ops).toHaveLength(5);
	});
});
