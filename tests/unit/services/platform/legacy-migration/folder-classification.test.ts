import {
	mkdirSync,
	mkdtempSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	deleteDisposable,
	isDisposable,
} from "../../../../../services/platform/legacy-migration/folder-classification";
import { nodeMigrationFs, type MigrationFs } from "../../../../../services/platform/legacy-migration/migration-fs";
import { snapshotTree } from "./helpers/tree";

function makeRoot(): string {
	return mkdtempSync(join(tmpdir(), "folder-class-"));
}

function put(root: string, rel: string, data = "x"): void {
	const abs = join(root, rel);
	mkdirSync(dirname(abs), { recursive: true });
	writeFileSync(abs, data);
}

describe("folder classification", () => {
	it("treats missing and empty dirs as disposable", () => {
		const root = makeRoot();
		expect(isDisposable(nodeMigrationFs, join(root, "missing"))).toBe(true);
		mkdirSync(join(root, "empty"));
		expect(isDisposable(nodeMigrationFs, join(root, "empty"))).toBe(true);
	});

	it("deletes a folder holding only Chromium entries", () => {
		const root = makeRoot();
		const dir = join(root, "d");
		put(dir, "Cache/data_0");
		put(dir, "GPUCache/index");
		put(dir, "Preferences", "{}");
		put(dir, ".DS_Store");
		expect(isDisposable(nodeMigrationFs, dir)).toBe(true);
		deleteDisposable(nodeMigrationFs, dir);
		expect(nodeMigrationFs.exists(dir)).toBe(false);
	});

	it("keeps unknown data: insights db, usage ledger, mixed", () => {
		const root = makeRoot();
		put(root, "a/insights/insights.db");
		put(root, "b/usage-ledger.json");
		put(root, "c/Cache/data_0");
		put(root, "c/notes.txt");
		for (const name of ["a", "b", "c"]) {
			expect(isDisposable(nodeMigrationFs, join(root, name))).toBe(false);
		}
	});

	it("refuses to delete a non-disposable dir and leaves it untouched", () => {
		const root = makeRoot();
		const dir = join(root, "d");
		put(dir, "Cache/data_0");
		put(dir, "notes.txt", "keep");
		const before = snapshotTree(dir);
		expect(() => deleteDisposable(nodeMigrationFs, dir)).toThrow("not disposable");
		expect(snapshotTree(dir)).toEqual(before);
	});

	it("is a no-op on a missing dir", () => {
		const root = makeRoot();
		expect(() => deleteDisposable(nodeMigrationFs, join(root, "nope"))).not.toThrow();
	});

	it("classifies a symlink to a populated dir as user data", () => {
		const root = makeRoot();
		const target = join(root, "target");
		put(target, "workspace-state.json", "{}");
		const link = join(root, "ai-14all");
		symlinkSync(target, link);
		expect(isDisposable(nodeMigrationFs, link)).toBe(false);
	});

	it("re-checks the allowlist at delete time", () => {
		const root = makeRoot();
		const dir = join(root, "d");
		put(dir, "Cache/data_0");
		let reads = 0;
		const touched: string[] = [];
		const fs: MigrationFs = {
			...nodeMigrationFs,
			readdir: (p) => {
				reads += 1;
				const names = nodeMigrationFs.readdir(p);
				return reads >= 2 ? [...names, "late-user-file"] : names;
			},
			rmTree: (p) => {
				touched.push(p);
				nodeMigrationFs.rmTree(p);
			},
			unlinkIfExists: (p) => {
				touched.push(p);
				nodeMigrationFs.unlinkIfExists(p);
			},
		};
		put(dir, "late-user-file", "keep");
		expect(() => deleteDisposable(fs, dir)).toThrow("not disposable");
		expect(touched.some((p) => p.endsWith("late-user-file"))).toBe(false);
		expect(nodeMigrationFs.readFile(join(dir, "late-user-file"))).toBe("keep");
	});

	it("removes only the link when dir is a symlink to a disposable target", () => {
		const root = makeRoot();
		const target = join(root, "target");
		put(target, "Cache/data_0");
		const link = join(root, "ai-14all");
		symlinkSync(target, link);
		deleteDisposable(nodeMigrationFs, link);
		expect(nodeMigrationFs.isSymlink(link)).toBe(false);
		expect(nodeMigrationFs.exists(link)).toBe(false);
		expect(nodeMigrationFs.exists(join(target, "Cache/data_0"))).toBe(true);
	});

	it("removes an allowlisted symlink entry as a link, keeping its target", () => {
		const root = makeRoot();
		const outside = join(root, "outside");
		put(outside, "precious.txt", "keep");
		const dir = join(root, "d");
		mkdirSync(dir);
		symlinkSync(outside, join(dir, "Cache"));
		deleteDisposable(nodeMigrationFs, dir);
		expect(nodeMigrationFs.exists(dir)).toBe(false);
		expect(nodeMigrationFs.readFile(join(outside, "precious.txt"))).toBe("keep");
	});
});
