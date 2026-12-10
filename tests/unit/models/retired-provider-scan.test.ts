// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { findHits as scan } from "./helpers/source-scan";

const repoRoot = resolve(__dirname, "../../..");
const RETIRED = /ezio/i;

function findHits(rootDir: string, dirs: string[]): string[] {
	return scan(rootDir, dirs, RETIRED);
}

describe("retired provider source scan", () => {
	it("inspects every file, whatever its type or name", () => {
		const root = mkdtempSync(join(tmpdir(), "scan-"));
		try {
			mkdirSync(join(root, "services", "deep"), { recursive: true });
			const put = (name: string, body: string | Buffer) =>
				writeFileSync(join(root, "services", name), body);
			put("schema.sql", "-- Ezio");
			put("conf.yaml", "agent: ezio");
			put("LICENSE", "EZIO");
			put(".hidden", "ezio");
			put(
				"blob.bin",
				Buffer.concat([Buffer.from([0xff, 0x00, 0xfe]), Buffer.from("ezio")]),
			);
			put("deep/my-ezio-file.txt", "");
			put("clean.ts", "export {};");
			expect(findHits(root, ["services"])).toEqual([
				"services/.hidden",
				"services/LICENSE",
				"services/blob.bin",
				"services/conf.yaml",
				"services/deep/my-ezio-file.txt",
				"services/schema.sql",
			]);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("finds the retired name only in its own module", () => {
		const dirs = ["electron", "services", "shared", "src", "assets"];
		const hits = findHits(repoRoot, dirs);
		expect(hits).toEqual(["shared/models/retired-provider.ts"]);
	});
});
