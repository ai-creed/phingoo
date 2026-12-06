import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The userData folder to use instead of the OS default, or null for none. An
 * e2e launch (`AI14ALL_E2E=1`) with no explicit `AI14ALL_USER_DATA_PATH` gets
 * a fresh temp folder, so it never writes the developer's real settings or
 * insights store. Under the e2e runner TMPDIR is the run's own folder, which
 * the runner deletes afterwards.
 */
export function userDataOverride(
	env: { AI14ALL_USER_DATA_PATH?: string; AI14ALL_E2E?: string },
	makeTemp: () => string = () =>
		mkdtempSync(join(tmpdir(), "ai14all-e2e-userdata-")),
): string | null {
	if (env.AI14ALL_USER_DATA_PATH) return env.AI14ALL_USER_DATA_PATH;
	if (env.AI14ALL_E2E === "1") return makeTemp();
	return null;
}
