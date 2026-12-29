import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Puts a file in place in one step: nobody sees half of it, and an interrupted
 * write leaves none under its final name. `root` is any folder on the same disk.
 * No name in it is free to take, so the file is written in a new folder, and
 * nothing but that is cleaned up.
 */
export function writeWhole(
	root: string,
	target: string,
	content: string | Buffer,
): void {
	const own = mkdtempSync(join(root, ".writing-"));
	try {
		const file = join(own, "file");
		writeFileSync(file, content);
		renameSync(file, target);
	} finally {
		rmSync(own, { recursive: true, force: true });
	}
}
