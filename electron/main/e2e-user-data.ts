import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, isAbsolute } from "node:path";
import { readEnv } from "../../shared/env/read-env.js";

/** Resolves links where the path exists; a missing path is compared as given. */
function realpathOrSelf(path: string): string {
	try {
		return realpathSync(path);
	} catch {
		return resolve(path);
	}
}

function isWithin(path: string, root: string): boolean {
	const rel = relative(root, path);
	return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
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
		const toReal = real.realpath ?? realpathOrSelf;
		if (
			isWithin(resolve(toReal(explicit)), resolve(toReal(real.defaultUserData)))
		) {
			throw new Error(
				`e2e launch refused: userData path ${explicit} is the real userData folder`,
			);
		}
	}
	if (explicit) return explicit;
	if (e2e) return makeTemp();
	return null;
}
