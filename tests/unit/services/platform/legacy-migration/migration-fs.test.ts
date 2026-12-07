import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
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

/** A real EACCES: stat of anything inside a folder with no search permission. */
const canDenyAccess = process.platform !== "win32" && process.getuid?.() !== 0;

function withLockedFolder(run: (inside: string) => void): void {
	const dir = mkdtempSync(join(tmpdir(), "mfs-"));
	const locked = join(dir, "locked");
	mkdirSync(join(locked, "child"), { recursive: true });
	chmodSync(locked, 0o000);
	try {
		run(join(locked, "child"));
	} finally {
		chmodSync(locked, 0o700);
	}
}

describe("nodeMigrationFs existence probes", () => {
	it("report absence for a missing path or a path under a file", () => {
		const dir = mkdtempSync(join(tmpdir(), "mfs-"));
		writeFileSync(join(dir, "file"), "x");
		for (const p of [join(dir, "missing"), join(dir, "file", "under")]) {
			expect(nodeMigrationFs.exists(p)).toBe(false);
			expect(nodeMigrationFs.isDirectory(p)).toBe(false);
			expect(nodeMigrationFs.isSymlink(p)).toBe(false);
		}
	});

	it("treat a dangling symlink as absent but still a symlink", () => {
		const dir = mkdtempSync(join(tmpdir(), "mfs-"));
		const link = join(dir, "link");
		symlinkSync(join(dir, "gone"), link);
		expect(nodeMigrationFs.exists(link)).toBe(false);
		expect(nodeMigrationFs.isDirectory(link)).toBe(false);
		expect(nodeMigrationFs.isSymlink(link)).toBe(true);
	});

	it.skipIf(!canDenyAccess)(
		"throw a real stat error instead of reporting absence",
		() => {
			withLockedFolder((inside) => {
				const eacces = expect.objectContaining({ code: "EACCES" });
				expect(() => nodeMigrationFs.exists(inside)).toThrow(eacces);
				expect(() => nodeMigrationFs.isDirectory(inside)).toThrow(eacces);
				expect(() => nodeMigrationFs.isSymlink(inside)).toThrow(eacces);
			});
		},
	);
});
