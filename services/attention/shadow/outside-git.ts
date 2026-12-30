import { existsSync, readlinkSync } from "node:fs";
import { dirname, isAbsolute, join, parse, sep } from "node:path";

/** As many as the system itself follows in one path, or more. */
const MOST_LINKS = 40;

function linkAt(path: string): string | null {
	try {
		return readlinkSync(path);
	} catch {
		return null;
	}
}

/**
 * Where a file or folder made at `path` would lie. `realpath` tells that only of
 * what exists, but a link can also name a place that is still to be made.
 */
function placeOf(path: string): string {
	// Not `resolve`: it takes away `link/..`, where the system follows the link.
	const whole = isAbsolute(path) ? path : `${process.cwd()}${sep}${path}`;
	const { root } = parse(whole);
	const names = whole.slice(root.length).split(sep);
	let place = root;
	for (let links = 0; names.length > 0; ) {
		const next = join(place, names.shift()!);
		const link = linkAt(next);
		if (link === null || ++links > MOST_LINKS) {
			place = next;
			continue;
		}
		if (isAbsolute(link)) place = root;
		names.unshift(...link.split(sep));
	}
	return place;
}

/** `path` need not exist yet; every link on the way to it is followed. */
export function isInsideGitWorktree(path: string): boolean {
	let current = placeOf(path);
	for (;;) {
		// A linked worktree and a submodule have a `.git` file, not a folder.
		if (existsSync(join(current, ".git"))) return true;
		const parent = dirname(current);
		if (parent === current) return false;
		current = parent;
	}
}

/**
 * The same for a file. One that is renamed to `path` lies where that name does,
 * one that is written to it where the name leads, so neither may be in Git.
 */
export function isFileInsideGitWorktree(path: string): boolean {
	return isInsideGitWorktree(dirname(path)) || isInsideGitWorktree(path);
}
