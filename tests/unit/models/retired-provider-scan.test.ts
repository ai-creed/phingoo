// @vitest-environment node
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

const repoRoot = resolve(__dirname, "../../..");
const RETIRED = /ezio/i;

function findHits(rootDir: string, dirs: string[]): string[] {
	const hits: string[] = [];
	const walk = (dir: string) => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const full = join(dir, entry.name);
			if (entry.isDirectory()) {
				walk(full);
			} else if (entry.isFile()) {
				const rel = relative(rootDir, full).split(sep).join("/");
				const content = readFileSync(full).toString("latin1");
				if (RETIRED.test(rel) || RETIRED.test(content)) {
					hits.push(rel);
				}
			}
		}
	};
	for (const dir of dirs) {
		walk(join(rootDir, dir));
	}
	return hits.sort();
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
