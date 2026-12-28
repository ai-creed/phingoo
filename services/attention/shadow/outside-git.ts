import { existsSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** `dir` need not exist yet: its nearest existing parent decides. */
export function isInsideGitWorktree(dir: string): boolean {
	let current = resolve(dir);
	while (!existsSync(current)) current = dirname(current);
	// A symlink can lead into a repository its own path gives no sign of.
	current = realpathSync(current);
	for (;;) {
		// A linked worktree and a submodule have a `.git` file, not a folder.
		if (existsSync(join(current, ".git"))) return true;
		const parent = dirname(current);
		if (parent === current) return false;
		current = parent;
	}
}
