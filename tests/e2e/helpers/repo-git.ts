import { execFileSync } from "node:child_process";
import { renameSync, rmSync } from "node:fs";
import type { TestRepo } from "../fixtures/create-test-repo";

export function git(cwd: string, ...args: string[]): string {
	return execFileSync("git", args, {
		cwd,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	}).trim();
}

/**
 * Replaces the repository's history with a new chain whose root is the first
 * subject, so the commit list holds exactly these commits. The merge-target
 * refs move to the root, because the list adds the target branch's commits
 * below the branch's own. Returns full SHAs, oldest first.
 */
export function makeCommitChain(cwd: string, subjects: string[]): string[] {
	const shas: string[] = [];
	subjects.forEach((subject, index) => {
		const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], {
			cwd,
			encoding: "utf8",
			input: `${subject}\n`,
		}).trim();
		const tree = execFileSync("git", ["mktree"], {
			cwd,
			encoding: "utf8",
			input: `100644 blob ${blob}\tchain.txt\n`,
		}).trim();
		const parent = shas[index - 1];
		shas.push(
			git(
				cwd,
				"commit-tree",
				tree,
				...(parent ? ["-p", parent] : []),
				"-m",
				subject,
			),
		);
	});
	git(cwd, "reset", "--hard", shas[shas.length - 1]!);
	for (const ref of ["origin/main", "origin/master"]) {
		git(cwd, "update-ref", `refs/remotes/${ref}`, shas[0]!);
	}
	return shas;
}

/** Puts the repository's branch, merge-target refs and files back on `base`. */
export function resetRepo(cwd: string, base: string): void {
	git(cwd, "reset", "--hard", base);
	git(cwd, "clean", "-fdq");
	for (const ref of ["origin/main", "origin/master"]) {
		git(cwd, "update-ref", `refs/remotes/${ref}`, base);
	}
}

/** Renames the repository's folder. Git finds its linked worktree there too. */
export function moveRepo({ repoPath, worktreePath }: TestRepo): TestRepo {
	const movedPath = `${repoPath}-moved`;
	renameSync(repoPath, movedPath);
	const moved = {
		repoPath: movedPath,
		worktreePath: worktreePath.replace(repoPath, movedPath),
		cleanup: () => rmSync(movedPath, { recursive: true, force: true }),
	};
	// Until then git names the linked worktree by its old path.
	git(movedPath, "worktree", "repair", moved.worktreePath);
	return moved;
}

export function shortSha(cwd: string, sha: string): string {
	return git(cwd, "log", "-1", "--format=%h", sha);
}
