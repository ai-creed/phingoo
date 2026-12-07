import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import {
	basename,
	dirname,
	isAbsolute,
	join,
	relative,
	resolve,
	sep,
} from "node:path";
import { readEnv } from "../../shared/env/read-env.js";

/**
 * Where a path really lands: links are resolved in its deepest existing
 * ancestor and the missing tail is appended, so a not-yet-created child under
 * a link is compared at the link's target.
 */
export function realLocation(
	path: string,
	realpath: (path: string) => string = realpathSync,
): string {
	const tail: string[] = [];
	let current = resolve(path);
	for (;;) {
		try {
			return join(realpath(current), ...tail);
		} catch {
			const parent = dirname(current);
			if (parent === current) return resolve(path);
			tail.unshift(basename(current));
			current = parent;
		}
	}
}

export function isWithin(path: string, root: string): boolean {
	const rel = relative(root, path);
	if (rel === "") return true;
	if (isAbsolute(rel)) return false;
	// Outside only when the first segment is exactly "..": a child named
	// "..foo" is still inside.
	return rel !== ".." && !rel.startsWith(`..${sep}`);
}

/**
 * The userData folder to use instead of the OS default, or null for none. An
 * e2e launch (`AI14ALL_E2E=1`) with no explicit `PHINGOO_USER_DATA_PATH`
 * (or the legacy `AI14ALL_USER_DATA_PATH`) gets
 * a fresh temp folder, so it never writes the developer's real settings or
 * insights store. Under the e2e runner TMPDIR is the run's own folder, which
 * the runner deletes afterwards.
 *
 * An e2e launch whose path resolves to the real userData folder, or into it,
 * is refused: however the env was assembled, the app never starts on it.
 */
export function userDataOverride(
	env: NodeJS.ProcessEnv,
	makeTemp: () => string = () =>
		mkdtempSync(join(tmpdir(), "ai14all-e2e-userdata-")),
	real: {
		defaultUserData: string;
		realpath?: (path: string) => string;
	} | null = null,
): string | null {
	const e2e = env.AI14ALL_E2E === "1";
	const explicit = readEnv("USER_DATA_PATH", env);
	if (explicit && e2e && real) {
		const where = (p: string) => realLocation(p, real.realpath);
		if (isWithin(where(explicit), where(real.defaultUserData))) {
			throw new Error(
				`e2e launch refused: userData path ${explicit} is the real userData folder`,
			);
		}
	}
	if (explicit) return explicit;
	if (e2e) return makeTemp();
	return null;
}
