// @vitest-environment node
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { isInsideGitWorktree } from "../../../../services/attention/shadow/outside-git";

/** Holds a worktree at `repo` and a folder without one at `free`. */
let root: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "git-"));
	for (const place of ["repo", "free"]) {
		mkdirSync(join(root, place, "sub"), { recursive: true });
		writeFileSync(join(root, place, "file"), "");
	}
	mkdirSync(join(root, "repo/.git"));
	mkdirSync(join(root, "out/a"), { recursive: true });
});

const link = (at: string, target: string) =>
	symlinkSync(target, join(root, at));
const isInside = (path: string) => isInsideGitWorktree(join(root, path));

describe("isInsideGitWorktree", () => {
	it("finds the repository above a folder, whether or not that exists", () => {
		for (const path of ["repo", "repo/sub", "repo/new/deep", "repo/.git/x"])
			expect(isInside(path), path).toBe(true);
		for (const path of ["free", "free/sub", "free/new/deep", "out/a"])
			expect(isInside(path), path).toBe(false);
	});

	it("knows the `.git` file of a linked worktree or a submodule", () => {
		writeFileSync(join(root, "free/.git"), "gitdir: /elsewhere\n");
		expect(isInside("free/new/deep")).toBe(true);
	});

	it.each([
		["repo", true],
		["free", false],
	])("follows every link that leads to %s: %s", (place, inside) => {
		const target = join(root, place);
		link("out/folder", target);
		link("out/a/deep", join(target, "sub"));
		link("out/file", join(target, "file"));
		link("out/absent", join(target, "new"));
		link("out/absent-deep", join(target, "new/deeper/still"));
		link("out/again", "folder");
		link("out/again-absent", "again/new");
		link("out/relative", `../${place}/new`);
		link("out/slash", `${target}/`);
		for (const path of [
			...["out/folder", "out/folder/x/y", "out/a/deep", "out/a/deep/x/y"],
			...["out/file", "out/absent", "out/absent/x/y", "out/absent-deep/x"],
			...["out/again", "out/again/x", "out/again-absent", "out/relative/x"],
			"out/slash/x",
		])
			expect(isInside(path), path).toBe(inside);
	});

	it("takes a relative link from where it really lies", () => {
		mkdirSync(join(root, "free/sub/deep"));
		link("out/a/in", join(root, "free/sub/deep"));
		link("free/sub/deep/up", "../../../repo/new");
		// Seen from `out/a/in` that would be the folder `out/repo`.
		expect(isInside("out/a/in/up/x")).toBe(true);
	});

	it("goes up from where a link inside a link's path leads", () => {
		link("out/via", join(root, "repo/sub"));
		link("out/back", "via/../new");
		expect(isInside("out/back/x")).toBe(true);
	});

	it("a link out of a repository leads out of it", () => {
		link("repo/exit", join(root, "free/new"));
		expect(isInside("repo/exit/x")).toBe(false);
	});

	it("does not follow links in a circle for ever", () => {
		link("out/one", "two");
		link("out/two", "one");
		link("repo/round", "round");
		expect(isInside("out/one/x")).toBe(false);
		expect(isInside("repo/round/x")).toBe(true);
	});
});
