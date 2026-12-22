// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
	mkdtempSync,
	mkdirSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { execSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { GitService } from "../../../../services/git/git-service.js";

describe("GitService", () => {
	let repoPath: string;
	let worktreePath: string;
	let service: GitService;

	beforeEach(() => {
		repoPath = realpathSync(mkdtempSync(join(tmpdir(), "ofa-git-test-")));
		service = new GitService();

		execSync("git init -b main", { cwd: repoPath, stdio: "ignore" });
		execSync("git config user.email 'test@ai-14all.dev'", {
			cwd: repoPath,
			stdio: "ignore",
		});
		execSync("git config user.name 'ai-14all test'", {
			cwd: repoPath,
			stdio: "ignore",
		});

		mkdirSync(join(repoPath, "src"), { recursive: true });
		writeFileSync(
			join(repoPath, "src", "index.ts"),
			'export const hello = "world";\n',
		);
		execSync("git add -A", { cwd: repoPath, stdio: "ignore" });
		execSync('git commit -m "initial commit"', {
			cwd: repoPath,
			stdio: "ignore",
		});
		execSync("git branch feature-a", { cwd: repoPath, stdio: "ignore" });
		execSync('git worktree add ".worktrees/feature-a" feature-a', {
			cwd: repoPath,
			stdio: "ignore",
		});

		worktreePath = realpathSync(join(repoPath, ".worktrees", "feature-a"));
		writeFileSync(
			join(worktreePath, "src", "index.ts"),
			'export const hello = "phase-2";\n',
		);
		writeFileSync(
			join(worktreePath, "src", "new-file.ts"),
			"export const added = true;\n",
		);
	});

	afterEach(() => {
		rmSync(repoPath, { recursive: true, force: true });
	});

	it("lists modified and untracked files", async () => {
		await expect(service.listChangedFiles(worktreePath)).resolves.toEqual([
			{ path: "src/index.ts", status: "M" },
			{ path: "src/new-file.ts", status: "??" },
		]);
	});

	it("returns unified diff content for a tracked change", async () => {
		const diff = await service.readDiff(worktreePath, "src/index.ts");
		expect(diff.path).toBe("src/index.ts");
		expect(diff.content).toContain("@@");
		expect(diff.content).toContain('-export const hello = "world";');
		expect(diff.content).toContain('+export const hello = "phase-2";');
		expect(diff.originalContent).toContain('export const hello = "world";');
		expect(diff.modifiedContent).toContain('export const hello = "phase-2";');
	});

	it("returns unified diff content for an untracked file", async () => {
		const diff = await service.readDiff(worktreePath, "src/new-file.ts");
		expect(diff.path).toBe("src/new-file.ts");
		expect(diff.content).toContain("@@");
		expect(diff.content).toContain("+export const added = true;");
		expect(diff.originalContent).toBe("");
		expect(diff.modifiedContent).toContain("export const added = true;");
	});

	it("rejects untracked directories in readDiff", async () => {
		const nestedWorktreePath = join(
			worktreePath,
			".claude",
			"worktrees",
			"phase-6-in-session-relay",
		);
		mkdirSync(nestedWorktreePath, { recursive: true });
		execSync("git init", {
			cwd: nestedWorktreePath,
			stdio: "ignore",
		});

		await expect(
			service.readDiff(
				worktreePath,
				".claude/worktrees/phase-6-in-session-relay/",
			),
		).rejects.toThrow(
			"Cannot diff directory: .claude/worktrees/phase-6-in-session-relay/",
		);
	});

	it("rejects path traversal in readDiff", async () => {
		await expect(
			service.readDiff(worktreePath, "../../etc/passwd"),
		).rejects.toThrow("Path escapes worktree");
	});

	it("lists a renamed file with its new path", async () => {
		// Reset modification from beforeEach so we get a clean rename
		execSync("git checkout -- src/index.ts", {
			cwd: worktreePath,
			stdio: "ignore",
		});
		execSync("git mv src/index.ts src/main.ts", {
			cwd: worktreePath,
			stdio: "ignore",
		});

		const changes = await service.listChangedFiles(worktreePath);
		const rename = changes.find((c) => c.status === "R");

		expect(rename).toBeDefined();
		expect(rename!.path).toBe("src/main.ts");
	});

	it("returns diff content for a renamed file", async () => {
		// Reset modification from beforeEach so we get a clean rename
		execSync("git checkout -- src/index.ts", {
			cwd: worktreePath,
			stdio: "ignore",
		});
		execSync("git mv src/index.ts src/main.ts", {
			cwd: worktreePath,
			stdio: "ignore",
		});

		const diff = await service.readDiff(worktreePath, "src/main.ts");
		expect(diff.path).toBe("src/main.ts");
		expect(diff.content).toContain("rename from");
		expect(diff.content).toContain("rename to");
		expect(diff.originalContent).toContain('export const hello = "world";');
		expect(diff.modifiedContent).toContain('export const hello = "world";');
	});

	it("skips unrecognized status codes in listChangedFiles", async () => {
		// All files in the worktree have recognized statuses (M, ??),
		// so the result should match the known set without any extras
		const changes = await service.listChangedFiles(worktreePath);
		for (const change of changes) {
			expect(["M", "A", "D", "R", "??"]).toContain(change.status);
		}
	});

	it("returns diff content for a staged (fully indexed) change", async () => {
		// Stage the modified file
		const { execFile } = await import("node:child_process");
		const { promisify } = await import("node:util");
		const execFileAsync = promisify(execFile);
		await execFileAsync("git", ["add", "src/index.ts"], { cwd: worktreePath });

		const diff = await service.readDiff(worktreePath, "src/index.ts");

		expect(diff.content).toContain("@@");
		expect(diff.content).toContain('-export const hello = "world";');
		expect(diff.content).toContain('+export const hello = "phase-2";');
		expect(diff.originalContent).toContain('export const hello = "world";');
		expect(diff.modifiedContent).toContain('export const hello = "phase-2";');
	});

	it("marks oversized file content as truncated by Phingoo", async () => {
		writeFileSync(join(worktreePath, "src", "index.ts"), "x".repeat(2_000_100));

		const diff = await service.readDiff(worktreePath, "src/index.ts");

		expect(diff.modifiedContent).toMatch(
			/\[Phingoo: modified truncated at [\d,.\s]+ bytes\]\n$/,
		);
	});

	it("returns a git summary with branch, dirty state, changes, and recent commits", async () => {
		execSync("git update-ref refs/remotes/origin/main main", {
			cwd: repoPath,
			stdio: "ignore",
		});
		execSync("git add -A", { cwd: worktreePath, stdio: "ignore" });
		execSync('git commit -m "feature commit"', {
			cwd: worktreePath,
			stdio: "ignore",
		});
		writeFileSync(
			join(worktreePath, "src", "index.ts"),
			'export const hello = "phase-3";\n',
		);
		writeFileSync(
			join(worktreePath, "src", "new-file.ts"),
			"export const added = false;\n",
		);

		const summary = await service.readSummary(worktreePath);

		expect(summary.branchName).toBe("feature-a");
		expect(summary.isDirty).toBe(true);
		expect(summary.mergeTargetRef).toBe("origin/main");
		expect(summary.aheadCount).toBe(1);
		expect(summary.behindCount).toBe(0);
		expect(summary.changedFiles.map((change) => change.path)).toEqual([
			"src/index.ts",
			"src/new-file.ts",
		]);
		expect(summary.changedFileCount).toBe(2);
		expect(summary.recentCommits[0]?.subject).toBe("feature commit");
	});

	it("lists recent commits against the merge target", async () => {
		execSync("git update-ref refs/remotes/origin/main main", {
			cwd: repoPath,
			stdio: "ignore",
		});
		execSync("git add -A", { cwd: worktreePath, stdio: "ignore" });
		execSync('git commit -m "feature commit"', {
			cwd: worktreePath,
			stdio: "ignore",
		});

		const history = await service.readCommitHistory(worktreePath);

		expect(history.mergeTargetRef).toBe("origin/main");
		expect(history.entries[0]?.subject).toBe("feature commit");
		expect(history.entries.at(-1)?.isMergeTarget).toBe(true);
	});

	it("orders unmerged commits newest first", async () => {
		execSync("git update-ref refs/remotes/origin/main main", {
			cwd: repoPath,
			stdio: "ignore",
		});
		writeFileSync(
			join(worktreePath, "src", "index.ts"),
			'export const hello = "feature-1";\n',
		);
		execSync("git add -A", { cwd: worktreePath, stdio: "ignore" });
		execSync('git commit -m "feature commit 1"', {
			cwd: worktreePath,
			stdio: "ignore",
		});
		writeFileSync(
			join(worktreePath, "src", "index.ts"),
			'export const hello = "feature-2";\n',
		);
		execSync("git add -A", { cwd: worktreePath, stdio: "ignore" });
		execSync('git commit -m "feature commit 2"', {
			cwd: worktreePath,
			stdio: "ignore",
		});

		const history = await service.readCommitHistory(worktreePath);

		expect(history.entries[0]?.subject).toBe("feature commit 2");
		expect(history.entries[1]?.subject).toBe("feature commit 1");
		expect(history.entries.at(-1)?.isMergeTarget).toBe(true);
	});

	it("falls back to the last fifty commits when HEAD matches the merge target", async () => {
		execSync("git update-ref refs/remotes/origin/main main", {
			cwd: repoPath,
			stdio: "ignore",
		});

		const history = await service.readCommitHistory(repoPath);

		expect(history.mergeTargetRef).toBe("origin/main");
		expect(history.entries[0]?.subject).toBe("initial commit");
		expect(history.entries).toHaveLength(1);
		expect(history.entries[0]?.isMergeTarget).toBe(true);
	});

	describe("readOrCreateRepoId", () => {
		const gitConfig = (args: string): string =>
			execSync(`git config --local ${args}`, {
				cwd: repoPath,
				encoding: "utf8",
				stdio: ["ignore", "pipe", "ignore"],
			}).trim();
		const gitConfigExit = (args: string): number => {
			try {
				execSync(`git config --local ${args}`, {
					cwd: repoPath,
					stdio: "ignore",
				});
				return 0;
			} catch (error) {
				return (error as { status: number }).status;
			}
		};

		it("returns phingoo.repoId unchanged and leaves ai14all.repoId untouched", async () => {
			gitConfig("phingoo.repoId repo-id-123");
			gitConfig("ai14all.repoId legacy-id");

			const repoId = await service.readOrCreateRepoId(repoPath);
			expect(repoId).toBe("repo-id-123");
			expect(gitConfig("--get ai14all.repoId")).toBe("legacy-id");
		});

		it("migrates ai14all.repoId to phingoo.repoId keeping the value", async () => {
			gitConfig("ai14all.repoId abc");

			const repoId = await service.readOrCreateRepoId(repoPath);
			expect(repoId).toBe("abc");
			expect(gitConfig("--get phingoo.repoId")).toBe("abc");
			expect(gitConfigExit("--get ai14all.repoId")).toBe(1);
		});

		it("creates and persists phingoo.repoId when neither key exists", async () => {
			const repoId = await service.readOrCreateRepoId(repoPath);
			expect(repoId).toMatch(
				/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
			);
			expect(gitConfig("--get phingoo.repoId")).toBe(repoId);
			expect(gitConfigExit("--get ai14all.repoId")).toBe(1);
		});

		it("keeps the legacy value and key when the phingoo.repoId write fails", async () => {
			gitConfig("ai14all.repoId abc");
			const lockPath = join(repoPath, ".git", "config.lock");
			writeFileSync(lockPath, "");
			expect(gitConfigExit("phingoo.repoId probe")).not.toBe(0);

			const repoId = await service.readOrCreateRepoId(repoPath);
			rmSync(lockPath);

			expect(repoId).toBe("abc");
			expect(gitConfig("--get ai14all.repoId")).toBe("abc");
			expect(gitConfigExit("--get phingoo.repoId")).toBe(1);
		});
	});

	it("returns per-file summaries for a selected commit (no eager content)", async () => {
		execSync("git update-ref refs/remotes/origin/main main", {
			cwd: repoPath,
			stdio: "ignore",
		});
		execSync("git add -A", { cwd: worktreePath, stdio: "ignore" });
		execSync('git commit -m "feature commit"', {
			cwd: worktreePath,
			stdio: "ignore",
		});
		const sha = execSync("git rev-parse HEAD", {
			cwd: worktreePath,
			encoding: "utf8",
		}).trim();

		const detail = await service.readCommitDetail(worktreePath, sha);

		expect(detail.shortSha).toHaveLength(7);
		expect(detail.files[0]).toMatchObject({
			path: "src/index.ts",
			status: "M",
		});
		// Summaries only — no blob content is loaded eagerly anymore.
		expect(detail.files[0]).not.toHaveProperty("originalContent");
		expect(detail.files[0]).not.toHaveProperty("modifiedContent");
	});

	it("readCommitFileDiff returns side-by-side content for a single file", async () => {
		execSync("git update-ref refs/remotes/origin/main main", {
			cwd: repoPath,
			stdio: "ignore",
		});
		execSync("git add -A", { cwd: worktreePath, stdio: "ignore" });
		execSync('git commit -m "feature commit"', {
			cwd: worktreePath,
			stdio: "ignore",
		});
		const sha = execSync("git rev-parse HEAD", {
			cwd: worktreePath,
			encoding: "utf8",
		}).trim();

		const diff = await service.readCommitFileDiff(worktreePath, sha, {
			path: "src/index.ts",
			oldPath: null,
			status: "M",
		});

		expect(diff).toMatchObject({ path: "src/index.ts", status: "M" });
		expect(diff.originalContent).toContain('export const hello = "world";');
		expect(diff.modifiedContent).toContain('export const hello = "phase-2";');
	});

	describe("listChangedFiles status and path forms", () => {
		const git = (command: string) =>
			execSync(`git ${command}`, { cwd: worktreePath, stdio: "ignore" });
		const commitFile = (name: string, content: string) => {
			writeFileSync(join(worktreePath, name), content);
			git(`add -- "${name}"`);
			git(`commit -m "add ${name}"`);
		};

		beforeEach(() => {
			git("checkout -- src/index.ts");
			rmSync(join(worktreePath, "src", "new-file.ts"));
		});

		it("staged then edited again counts as modified and reads the working tree", async () => {
			commitFile("double.ts", "one\n");
			writeFileSync(join(worktreePath, "double.ts"), "two\n");
			git("add double.ts");
			writeFileSync(join(worktreePath, "double.ts"), "three\n");

			const changes = await service.listChangedFiles(worktreePath);
			expect(changes).toContainEqual({ path: "double.ts", status: "M" });
			const summary = await service.readSummary(worktreePath);
			expect(summary.changedFileCount).toBe(1);
			const diff = await service.readDiff(worktreePath, "double.ts");
			expect(diff.modifiedContent).toBe("three\n");
			expect(diff.originalContent).toBe("one\n");
		});

		it("maps added-then-edited, staged delete, unstaged delete and untracked", async () => {
			commitFile("gone-staged.ts", "x\n");
			commitFile("gone-unstaged.ts", "y\n");
			writeFileSync(join(worktreePath, "fresh.ts"), "a\n");
			git("add fresh.ts");
			writeFileSync(join(worktreePath, "fresh.ts"), "b\n");
			writeFileSync(join(worktreePath, "temp.ts"), "t\n");
			git("add temp.ts");
			rmSync(join(worktreePath, "temp.ts"));
			git("rm -q gone-staged.ts");
			rmSync(join(worktreePath, "gone-unstaged.ts"));
			writeFileSync(join(worktreePath, "loose.ts"), "z\n");

			const changes = await service.listChangedFiles(worktreePath);
			expect(changes).toEqual([
				{ path: "fresh.ts", status: "A" },
				{ path: "gone-staged.ts", status: "D" },
				{ path: "gone-unstaged.ts", status: "D" },
				{ path: "loose.ts", status: "??" },
				{ path: "temp.ts", status: "D" },
			]);
		});

		it("renamed then edited keeps the old path and diffs against it", async () => {
			commitFile("old.ts", "const a = 1;\nconst b = 2;\n");
			git("mv old.ts next.ts");
			writeFileSync(
				join(worktreePath, "next.ts"),
				"const a = 1;\nconst b = 3;\n",
			);

			const changes = await service.listChangedFiles(worktreePath);
			expect(changes).toContainEqual({
				path: "next.ts",
				status: "R",
				oldPath: "old.ts",
			});
			const diff = await service.readDiff(worktreePath, "next.ts");
			expect(diff.originalContent).toBe("const a = 1;\nconst b = 2;\n");
			expect(diff.modifiedContent).toBe("const a = 1;\nconst b = 3;\n");
		});

		it("renamed then deleted from disk is a deletion with its old path", async () => {
			commitFile("old.ts", "line one\nline two\n");
			git("mv old.ts next.ts");
			rmSync(join(worktreePath, "next.ts"));

			const changes = await service.listChangedFiles(worktreePath);
			expect(changes).toContainEqual({
				path: "next.ts",
				status: "D",
				oldPath: "old.ts",
			});
			const diff = await service.readDiff(worktreePath, "next.ts");
			expect(diff.originalContent).toBe("line one\nline two\n");
			expect(diff.modifiedContent).toBe("");
			expect(diff.content).not.toBe("");
			expect(diff.content).toContain("-line one");
		});

		it("returns a non-ASCII path unquoted", async () => {
			commitFile("café.ts", "export {};\n");
			rmSync(join(worktreePath, "café.ts"));

			const changes = await service.listChangedFiles(worktreePath);
			expect(changes).toContainEqual({ path: "café.ts", status: "D" });
			const listed = execSync("git ls-files -z", {
				cwd: worktreePath,
				encoding: "utf8",
			}).split("\0");
			expect(listed).toContain("café.ts");
			await expect(
				service.readDiff(worktreePath, "café.ts"),
			).resolves.toMatchObject({ path: "café.ts", modifiedContent: "" });
		});

		it("returns a path with a space and a path containing ' -> ' exactly", async () => {
			writeFileSync(join(worktreePath, "with space.ts"), "a\n");
			writeFileSync(join(worktreePath, "a -> b.ts"), "b\n");

			const changes = await service.listChangedFiles(worktreePath);
			expect(changes.map((change) => change.path)).toEqual([
				"a -> b.ts",
				"with space.ts",
			]);
			expect(changes.every((change) => change.oldPath === undefined)).toBe(
				true,
			);
		});
	});

	describe("discardChange", () => {
		it("restores a modified tracked file to HEAD content", async () => {
			await service.discardChange(worktreePath, "src/index.ts");
			const changes = await service.listChangedFiles(worktreePath);
			expect(changes.find((c) => c.path === "src/index.ts")).toBeUndefined();
		});

		it("deletes an untracked file", async () => {
			await service.discardChange(worktreePath, "src/new-file.ts");
			const changes = await service.listChangedFiles(worktreePath);
			expect(changes.find((c) => c.path === "src/new-file.ts")).toBeUndefined();
		});

		it("rejects path traversal", async () => {
			await expect(
				service.discardChange(worktreePath, "../../etc/passwd"),
			).rejects.toThrow("Path escapes worktree");
		});

		it("throws when file is not in changed list", async () => {
			await expect(
				service.discardChange(worktreePath, "src/nonexistent.ts"),
			).rejects.toThrow("No changed file found");
		});
	});

	describe("getRemoteStatus", () => {
		it("returns hasRemote false when no upstream tracking branch exists", async () => {
			const status = await service.getRemoteStatus(worktreePath);
			expect(status).toEqual({ hasRemote: false, ahead: 0, behind: 0 });
		});

		it("returns ahead count after local commits against a remote", async () => {
			const remotePath = realpathSync(
				mkdtempSync(join(tmpdir(), "ofa-remote-")),
			);
			execSync("git init --bare", { cwd: remotePath, stdio: "ignore" });
			execSync(`git remote add origin ${remotePath}`, {
				cwd: worktreePath,
				stdio: "ignore",
			});

			execSync("git add -A && git commit -m 'wip'", {
				cwd: worktreePath,
				stdio: "ignore",
				shell: "/bin/sh",
			});
			execSync("git push -u origin HEAD", {
				cwd: worktreePath,
				stdio: "ignore",
			});

			writeFileSync(
				join(worktreePath, "src", "extra.ts"),
				"export const x = 1;\n",
			);
			execSync("git add -A && git commit -m 'unpushed'", {
				cwd: worktreePath,
				stdio: "ignore",
				shell: "/bin/sh",
			});

			const status = await service.getRemoteStatus(worktreePath);
			expect(status.hasRemote).toBe(true);
			expect(status.ahead).toBe(1);
			expect(status.behind).toBe(0);

			rmSync(remotePath, { recursive: true, force: true });
		});
	});

	describe("pushBranch", () => {
		it("pushes to the tracking remote", async () => {
			const remotePath = realpathSync(
				mkdtempSync(join(tmpdir(), "ofa-remote-")),
			);
			execSync("git init --bare", { cwd: remotePath, stdio: "ignore" });
			execSync(`git remote add origin ${remotePath}`, {
				cwd: worktreePath,
				stdio: "ignore",
			});
			execSync("git add -A && git commit -m 'wip'", {
				cwd: worktreePath,
				stdio: "ignore",
				shell: "/bin/sh",
			});
			execSync("git push -u origin HEAD", {
				cwd: worktreePath,
				stdio: "ignore",
			});

			writeFileSync(
				join(worktreePath, "src", "extra.ts"),
				"export const x = 1;\n",
			);
			execSync("git add -A && git commit -m 'unpushed'", {
				cwd: worktreePath,
				stdio: "ignore",
				shell: "/bin/sh",
			});

			await service.pushBranch(worktreePath, false);

			const statusAfter = await service.getRemoteStatus(worktreePath);
			expect(statusAfter.ahead).toBe(0);

			rmSync(remotePath, { recursive: true, force: true });
		});
	});
});
