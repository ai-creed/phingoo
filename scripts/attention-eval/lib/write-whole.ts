import {
	mkdirSync,
	mkdtempSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { isFileInsideGitWorktree } from "../../../services/attention/shadow/outside-git.js";

/**
 * Puts a file in place in one step: nobody sees half of it, and an interrupted
 * write leaves none under its final name. A link of that name is replaced, not
 * followed. `root` is a folder above it on the same disk. No name in it is free
 * to take, so the file is written in a new folder, and nothing but that is
 * cleaned up.
 */
export function writeWhole(
	root: string,
	target: string,
	content: string | Buffer,
): void {
	const beside = join(root, ".writing-");
	if ([target, beside].some(isFileInsideGitWorktree)) {
		throw new Error(`refusing to write inside a Git worktree: ${target}`);
	}
	mkdirSync(dirname(target), { recursive: true });
	const own = mkdtempSync(beside);
	try {
		const file = join(own, "file");
		writeFileSync(file, content);
		renameSync(file, target);
	} finally {
		rmSync(own, { recursive: true, force: true });
	}
}
