// @vitest-environment node
import { execFileSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { FileService } from "../../../services/files/file-service.js";
import { TerminalLinkResolver } from "../../../services/files/terminal-link-resolver.js";
import { GitService } from "../../../services/git/git-service.js";
import type { TerminalLinkCandidate } from "../../../shared/contracts/commands.js";
import type { GitChange } from "../../../shared/models/git-change.js";

let root = "";
let outside = "";
let counter = 0;

const fileService = new FileService();
const gitService = new GitService();
const resolver = new TerminalLinkResolver({
	listAllUnignoredFiles: (path) => fileService.listAllUnignoredFiles(path),
	listRootIgnoredFiles: (path) => fileService.listRootIgnoredFiles(path),
	listChangedFiles: (path) => gitService.listChangedFiles(path),
});

beforeAll(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "tl-")));
	outside = join(root, "out");
	mkdirSync(outside);
	writeFileSync(join(outside, "secret.txt"), "secret\n");
	writeFileSync(join(outside, "x.txt"), "outside x\n");
});

afterAll(() => {
	rmSync(root, { recursive: true, force: true });
});

function git(repo: string, ...args: string[]): void {
	execFileSync("git", args, { cwd: repo, stdio: "ignore" });
}

function makeRepo(): string {
	counter += 1;
	const repo = join(root, `r${counter}`);
	mkdirSync(repo);
	git(repo, "init", "-b", "main");
	git(repo, "config", "user.email", "t@example.test");
	git(repo, "config", "user.name", "t");
	return repo;
}

function write(repo: string, relativePath: string, content = "x\n"): void {
	const target = join(repo, relativePath);
	mkdirSync(join(target, ".."), { recursive: true });
	writeFileSync(target, content);
}

function commitAll(repo: string): void {
	git(repo, "add", "-A");
	git(repo, "commit", "-m", "c");
}

const path = (value: string): TerminalLinkCandidate => ({
	kind: "path",
	value,
});
const name = (value: string): TerminalLinkCandidate => ({
	kind: "name",
	value,
});

describe("resolver paths", () => {
	it("resolves a tracked file", async () => {
		const repo = makeRepo();
		write(repo, "src/a.ts");
		commitAll(repo);
		await expect(resolver.resolve(repo, [path("src/a.ts")])).resolves.toEqual([
			{ kind: "path", value: "src/a.ts", relativePath: "src/a.ts" },
		]);
	});

	it("resolves an untracked file", async () => {
		const repo = makeRepo();
		write(repo, "new.ts");
		await expect(resolver.resolve(repo, [path("new.ts")])).resolves.toEqual([
			{ kind: "path", value: "new.ts", relativePath: "new.ts" },
		]);
	});

	it("resolves a gitignored root file", async () => {
		const repo = makeRepo();
		write(repo, ".gitignore", ".env.local\ndist/\n");
		write(repo, ".env.local");
		await expect(resolver.resolve(repo, [path(".env.local")])).resolves.toEqual(
			[{ kind: "path", value: ".env.local", relativePath: ".env.local" }],
		);
	});

	it("resolves a gitignored nested file", async () => {
		const repo = makeRepo();
		write(repo, ".gitignore", ".env.local\ndist/\n");
		write(repo, "dist/out.js");
		await expect(
			resolver.resolve(repo, [path("dist/out.js")]),
		).resolves.toEqual([
			{ kind: "path", value: "dist/out.js", relativePath: "dist/out.js" },
		]);
	});

	it("does not resolve a directory", async () => {
		const repo = makeRepo();
		write(repo, "src/a.ts");
		await expect(resolver.resolve(repo, [path("src")])).resolves.toEqual([]);
	});

	it("does not resolve a missing path", async () => {
		const repo = makeRepo();
		write(repo, "a.ts");
		commitAll(repo);
		await expect(resolver.resolve(repo, [path("nope.ts")])).resolves.toEqual(
			[],
		);
	});

	it("resolves a tracked file deleted from disk", async () => {
		const repo = makeRepo();
		write(repo, "a.ts");
		commitAll(repo);
		rmSync(join(repo, "a.ts"));
		await expect(resolver.resolve(repo, [path("a.ts")])).resolves.toEqual([
			{ kind: "path", value: "a.ts", relativePath: "a.ts" },
		]);
	});

	it("resolves a file removed with git rm", async () => {
		const repo = makeRepo();
		write(repo, "a.ts");
		commitAll(repo);
		git(repo, "rm", "-q", "a.ts");
		await expect(resolver.resolve(repo, [path("a.ts")])).resolves.toEqual([
			{ kind: "path", value: "a.ts", relativePath: "a.ts" },
		]);
	});

	it("resolves a deleted tracked non-ASCII path", async () => {
		const repo = makeRepo();
		write(repo, "café.ts");
		commitAll(repo);
		rmSync(join(repo, "café.ts"));
		await expect(resolver.resolve(repo, [path("café.ts")])).resolves.toEqual([
			{ kind: "path", value: "café.ts", relativePath: "café.ts" },
		]);
	});

	it("resolves a renamed-then-deleted file by path and by name (RD)", async () => {
		const repo = makeRepo();
		write(repo, "old.ts", "one\ntwo\n");
		commitAll(repo);
		git(repo, "mv", "old.ts", "next.ts");
		rmSync(join(repo, "next.ts"));
		await expect(
			resolver.resolve(repo, [path("./next.ts"), name("next.ts")]),
		).resolves.toEqual([
			{ kind: "path", value: "./next.ts", relativePath: "next.ts" },
			{ kind: "name", value: "next.ts", relativePath: "next.ts" },
		]);
	});

	it("resolves a renamed-then-edited file by path and by name (RM)", async () => {
		const repo = makeRepo();
		write(repo, "old.ts", "one\ntwo\n");
		commitAll(repo);
		git(repo, "mv", "old.ts", "next.ts");
		write(repo, "next.ts", "one\nthree\n");
		await expect(
			resolver.resolve(repo, [path("next.ts"), name("next.ts")]),
		).resolves.toEqual([
			{ kind: "path", value: "next.ts", relativePath: "next.ts" },
			{ kind: "name", value: "next.ts", relativePath: "next.ts" },
		]);
	});
});

describe("resolver containment", () => {
	it("refuses a tracked symlink to a file outside, by path and by name", async () => {
		const repo = makeRepo();
		symlinkSync(join(outside, "secret.txt"), join(repo, "leak.txt"));
		commitAll(repo);
		await expect(resolver.resolve(repo, [path("leak.txt")])).resolves.toEqual(
			[],
		);
		await expect(resolver.resolve(repo, [name("leak.txt")])).resolves.toEqual(
			[],
		);
	});

	it("refuses a path below a tracked directory symlink to outside, by path and by name", async () => {
		const repo = makeRepo();
		symlinkSync(outside, join(repo, "linkdir"));
		commitAll(repo);
		await expect(
			resolver.resolve(repo, [path("linkdir/x.txt")]),
		).resolves.toEqual([]);
		await expect(resolver.resolve(repo, [name("x.txt")])).resolves.toEqual([]);
	});

	it("refuses a deleted path below a directory symlink to outside, by path and by name", async () => {
		const repo = makeRepo();
		write(repo, "linkdir/gone.txt");
		commitAll(repo);
		rmSync(join(repo, "linkdir"), { recursive: true });
		symlinkSync(outside, join(repo, "linkdir"));
		await expect(
			resolver.resolve(repo, [path("linkdir/gone.txt")]),
		).resolves.toEqual([]);
		await expect(resolver.resolve(repo, [name("gone.txt")])).resolves.toEqual(
			[],
		);
	});

	it("refuses a deleted path below a dangling directory symlink to a missing outside target, by path and by name", async () => {
		const repo = makeRepo();
		write(repo, "d/gone.txt");
		commitAll(repo);
		rmSync(join(repo, "d"), { recursive: true });
		symlinkSync(join(outside, "missing"), join(repo, "d"));
		await expect(resolver.resolve(repo, [path("d/gone.txt")])).resolves.toEqual(
			[],
		);
		await expect(resolver.resolve(repo, [name("gone.txt")])).resolves.toEqual(
			[],
		);
	});

	it("refuses a dangling file symlink pointing outside, by path and by name", async () => {
		// Its real location is outside the worktree, so it is not a link even
		// though git lists the symlink itself as a tracked file.
		const repo = makeRepo();
		symlinkSync(join(outside, "missing.txt"), join(repo, "dangling.txt"));
		commitAll(repo);
		await expect(
			resolver.resolve(repo, [path("dangling.txt")]),
		).resolves.toEqual([]);
		await expect(
			resolver.resolve(repo, [name("dangling.txt")]),
		).resolves.toEqual([]);
	});

	it("resolves a symlink that points to another file inside the repo", async () => {
		const repo = makeRepo();
		write(repo, "real.txt");
		symlinkSync("real.txt", join(repo, "alias.txt"));
		commitAll(repo);
		await expect(
			resolver.resolve(repo, [path("alias.txt"), name("alias.txt")]),
		).resolves.toEqual([
			{ kind: "path", value: "alias.txt", relativePath: "alias.txt" },
			{ kind: "name", value: "alias.txt", relativePath: "alias.txt" },
		]);
	});

	it("refuses escaping and odd path values without throwing", async () => {
		const repo = makeRepo();
		write(repo, "a.ts");
		commitAll(repo);
		const odd = ["../out/secret.txt", "/etc/hosts", "a.ts\0", "..\\out"];
		for (const value of odd) {
			await expect(resolver.resolve(repo, [path(value)])).resolves.toEqual([]);
		}
	});
});

describe("resolver names", () => {
	it("refuses a name that exists twice", async () => {
		const repo = makeRepo();
		write(repo, "README.md");
		write(repo, "docs/README.md");
		commitAll(repo);
		await expect(resolver.resolve(repo, [name("README.md")])).resolves.toEqual(
			[],
		);
	});

	it("resolves a root-level ignored file when it is the only one", async () => {
		const repo = makeRepo();
		write(repo, ".gitignore", ".env.local\n");
		write(repo, ".env.local");
		commitAll(repo);
		await expect(resolver.resolve(repo, [name(".env.local")])).resolves.toEqual(
			[{ kind: "name", value: ".env.local", relativePath: ".env.local" }],
		);
	});

	it("does not resolve a name found only under an ignored directory", async () => {
		const repo = makeRepo();
		write(repo, ".gitignore", "dist/\n");
		write(repo, "dist/index.js");
		commitAll(repo);
		await expect(resolver.resolve(repo, [name("index.js")])).resolves.toEqual(
			[],
		);
	});

	it("resolves a name whose only member is a deleted path", async () => {
		const repo = makeRepo();
		write(repo, "deep/only.ts");
		commitAll(repo);
		rmSync(join(repo, "deep", "only.ts"));
		await expect(resolver.resolve(repo, [name("only.ts")])).resolves.toEqual([
			{ kind: "name", value: "only.ts", relativePath: "deep/only.ts" },
		]);
	});

	it("refuses a name shared by a deleted path and an existing file", async () => {
		const repo = makeRepo();
		write(repo, "a/same.ts");
		write(repo, "b/same.ts");
		commitAll(repo);
		rmSync(join(repo, "a", "same.ts"));
		await expect(resolver.resolve(repo, [name("same.ts")])).resolves.toEqual(
			[],
		);
	});

	it("refuses tracked x.ts plus tracked vendor/x.ts", async () => {
		const repo = makeRepo();
		write(repo, "x.ts");
		write(repo, "vendor/x.ts");
		commitAll(repo);
		await expect(resolver.resolve(repo, [name("x.ts")])).resolves.toEqual([]);
	});

	it("resolves a tracked Makefile", async () => {
		const repo = makeRepo();
		write(repo, "Makefile");
		commitAll(repo);
		await expect(resolver.resolve(repo, [name("Makefile")])).resolves.toEqual([
			{ kind: "name", value: "Makefile", relativePath: "Makefile" },
		]);
	});

	it("resolves a tracked file named 42", async () => {
		const repo = makeRepo();
		write(repo, "42");
		commitAll(repo);
		await expect(resolver.resolve(repo, [name("42")])).resolves.toEqual([
			{ kind: "name", value: "42", relativePath: "42" },
		]);
	});

	it("resolves café.ts given in NFC and in NFD", async () => {
		const repo = makeRepo();
		const nfc = "café.ts";
		const nfd = "café.ts";
		write(repo, nfc);
		commitAll(repo);
		const result = await resolver.resolve(repo, [name(nfc), name(nfd)]);
		expect(result.map((entry) => entry.value)).toEqual([nfc, nfd]);
		expect(result.every((entry) => entry.relativePath === nfc)).toBe(true);
	});

	it("resolves a tracked café.ts deleted from disk by bare name", async () => {
		const repo = makeRepo();
		write(repo, "sub/café.ts");
		commitAll(repo);
		rmSync(join(repo, "sub", "café.ts"));
		await expect(resolver.resolve(repo, [name("café.ts")])).resolves.toEqual([
			{ kind: "name", value: "café.ts", relativePath: "sub/café.ts" },
		]);
	});
});

describe("resolver result shape", () => {
	it("counts a deleted tracked file once", async () => {
		const repo = makeRepo();
		write(repo, "dir/once.ts");
		commitAll(repo);
		rmSync(join(repo, "dir", "once.ts"));
		const listed = await fileService.listAllUnignoredFiles(repo);
		expect(listed).toContain("dir/once.ts");
		const changes = await gitService.listChangedFiles(repo);
		expect(changes).toContainEqual({ path: "dir/once.ts", status: "D" });
		await expect(resolver.resolve(repo, [name("once.ts")])).resolves.toEqual([
			{ kind: "name", value: "once.ts", relativePath: "dir/once.ts" },
		]);
	});

	it("resolves a path and a name with the same text independently", async () => {
		const repo = makeRepo();
		write(repo, "README.md");
		write(repo, "docs/README.md");
		commitAll(repo);
		await expect(
			resolver.resolve(repo, [path("README.md"), name("README.md")]),
		).resolves.toEqual([
			{ kind: "path", value: "README.md", relativePath: "README.md" },
		]);
	});

	it("returns entries with only kind, value and relativePath", async () => {
		const repo = makeRepo();
		write(repo, "a.ts");
		commitAll(repo);
		const result = await resolver.resolve(repo, [path("a.ts"), name("a.ts")]);
		expect(result.length).toBe(2);
		for (const entry of result) {
			expect(Object.keys(entry).sort()).toEqual([
				"kind",
				"relativePath",
				"value",
			]);
		}
	});
});

describe("resolver listing use", () => {
	const deps = () => ({
		listAllUnignoredFiles: vi.fn(async () => ["a.ts"]),
		listRootIgnoredFiles: vi.fn(async () => []),
		listChangedFiles: vi.fn(async (): Promise<GitChange[]> => []),
	});

	it("reads no listing for a path that exists", async () => {
		const repo = makeRepo();
		write(repo, "a.ts");
		const mocked = deps();
		await new TerminalLinkResolver(mocked).resolve(repo, [path("a.ts")]);
		expect(mocked.listAllUnignoredFiles).not.toHaveBeenCalled();
		expect(mocked.listRootIgnoredFiles).not.toHaveBeenCalled();
		expect(mocked.listChangedFiles).not.toHaveBeenCalled();
	});

	it("reads the changed files for a path that does not exist", async () => {
		const repo = makeRepo();
		const mocked = deps();
		await new TerminalLinkResolver(mocked).resolve(repo, [path("gone.ts")]);
		expect(mocked.listChangedFiles).toHaveBeenCalledTimes(1);
		expect(mocked.listAllUnignoredFiles).not.toHaveBeenCalled();
	});

	it("reads each listing once for several name candidates", async () => {
		const repo = makeRepo();
		write(repo, "a.ts");
		const mocked = deps();
		await new TerminalLinkResolver(mocked).resolve(repo, [
			name("a.ts"),
			name("b.ts"),
		]);
		expect(mocked.listAllUnignoredFiles).toHaveBeenCalledTimes(1);
		expect(mocked.listRootIgnoredFiles).toHaveBeenCalledTimes(1);
		expect(mocked.listChangedFiles).toHaveBeenCalledTimes(1);
	});

	describe("across requests", () => {
		it("shares one listing between concurrent requests", async () => {
			const repo = makeRepo();
			write(repo, "a.ts");
			const mocked = deps();
			let release = () => {};
			const held = new Promise<void>((resolve) => (release = resolve));
			mocked.listAllUnignoredFiles.mockImplementation(async () => {
				await held;
				return ["a.ts"];
			});
			mocked.listChangedFiles.mockImplementation(async () => {
				await held;
				return [];
			});
			const shared = new TerminalLinkResolver(mocked);
			const first = shared.resolve(repo, [name("a.ts")]);
			await vi.waitFor(() =>
				expect(mocked.listAllUnignoredFiles).toHaveBeenCalled(),
			);
			const second = shared.resolve(repo, [name("b.ts"), path("gone.ts")]);
			// Long enough for the second request to reach its own listing read.
			await new Promise((resolve) => setTimeout(resolve, 50));
			release();
			await Promise.all([first, second]);
			expect(mocked.listAllUnignoredFiles).toHaveBeenCalledTimes(1);
			expect(mocked.listRootIgnoredFiles).toHaveBeenCalledTimes(1);
			expect(mocked.listChangedFiles).toHaveBeenCalledTimes(1);
		});

		it("finds a new file by name on the request after an answered one", async () => {
			const repo = makeRepo();
			write(repo, "a.ts");
			write(repo, "new.ts");
			const mocked = deps();
			const shared = new TerminalLinkResolver(mocked);
			await expect(shared.resolve(repo, [name("new.ts")])).resolves.toEqual([]);
			mocked.listAllUnignoredFiles.mockResolvedValue(["a.ts", "new.ts"]);
			await expect(shared.resolve(repo, [name("new.ts")])).resolves.toEqual([
				{ kind: "name", value: "new.ts", relativePath: "new.ts" },
			]);
		});

		it("finds a file deleted after an answered request", async () => {
			const repo = makeRepo();
			const mocked = deps();
			const shared = new TerminalLinkResolver(mocked);
			await expect(shared.resolve(repo, [path("gone.ts")])).resolves.toEqual(
				[],
			);
			mocked.listChangedFiles.mockResolvedValue([
				{ path: "gone.ts", status: "D" },
			]);
			await expect(shared.resolve(repo, [path("gone.ts")])).resolves.toEqual([
				{ kind: "path", value: "gone.ts", relativePath: "gone.ts" },
			]);
		});

		it("finds a new file by path at once", async () => {
			const repo = makeRepo();
			const shared = new TerminalLinkResolver(deps());
			await expect(shared.resolve(repo, [path("new.ts")])).resolves.toEqual([]);
			write(repo, "new.ts");
			await expect(shared.resolve(repo, [path("new.ts")])).resolves.toEqual([
				{ kind: "path", value: "new.ts", relativePath: "new.ts" },
			]);
		});

		it("keeps the listings of two worktrees apart", async () => {
			const [one, two] = [makeRepo(), makeRepo()];
			write(one, "a.ts");
			const shared = new TerminalLinkResolver({
				...deps(),
				listAllUnignoredFiles: async (at) => (at === one ? ["a.ts"] : []),
			});
			await expect(shared.resolve(one, [name("a.ts")])).resolves.toHaveLength(
				1,
			);
			await expect(shared.resolve(two, [name("a.ts")])).resolves.toEqual([]);
		});

		it("does not keep a failed listing", async () => {
			const repo = makeRepo();
			write(repo, "a.ts");
			const mocked = deps();
			mocked.listAllUnignoredFiles.mockRejectedValueOnce(new Error("git"));
			const shared = new TerminalLinkResolver(mocked);
			await expect(shared.resolve(repo, [name("a.ts")])).resolves.toEqual([]);
			await expect(shared.resolve(repo, [name("a.ts")])).resolves.toHaveLength(
				1,
			);
		});
	});
});
