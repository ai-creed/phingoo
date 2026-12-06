import { execFileSync } from "node:child_process";

/**
 * Every dev Electron.app shares the `com.github.Electron` bundle id, so apps
 * killed by tests (this suite's or another project's) build one crash history.
 * macOS then shows a modal "reopen windows?" alert from window restoration
 * (`NSPersistentUIRestorer promptToIgnorePersistentStateWithCrashHistory`)
 * before launch finishes; `ready` never fires and `firstWindow` times out.
 *
 * The run turns restoration off for that dev bundle and puts the exact prior
 * state back afterwards: absent stays absent, a boolean gets its old value.
 * Any other prior state (another type, or unreadable) is left untouched, since
 * it could not be restored exactly. Phingoo's packaged bundle id is never used.
 */
const DOMAIN = "com.github.Electron";
const KEY = "ApplePersistenceIgnoreState";
/** Set by setup, read by teardown (both run in the Playwright runner process). */
const PRIOR_ENV = "AI14ALL_E2E_PRIOR_PERSISTENCE_IGNORE_STATE";

export type DefaultsRun = (args: string[]) => string;

type Options = {
	platform?: NodeJS.Platform;
	env?: NodeJS.ProcessEnv;
	run?: DefaultsRun;
};

const runDefaults: DefaultsRun = (args) =>
	execFileSync("defaults", args, {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	});

function isMissingKey(error: unknown): boolean {
	const e = error as { status?: number; stderr?: string | Buffer } | null;
	// Current macOS: "Could not find key …"; older releases: "… does not exist".
	return (
		e?.status === 1 &&
		/Could not find key|does not exist/.test(String(e.stderr ?? ""))
	);
}

/** "absent", "YES" or "NO"; null when the prior state is not one we can restore. */
function readPrior(run: DefaultsRun): "absent" | "YES" | "NO" | null {
	try {
		if (run(["read-type", DOMAIN, KEY]).trim() !== "Type is boolean") {
			return null;
		}
		return run(["read", DOMAIN, KEY]).trim() === "1" ? "YES" : "NO";
	} catch (error) {
		return isMissingKey(error) ? "absent" : null;
	}
}

export function disableMacWindowRestoration(options: Options = {}): void {
	const {
		platform = process.platform,
		env = process.env,
		run = runDefaults,
	} = options;
	if (platform !== "darwin") return;
	const prior = readPrior(run);
	if (prior === null) return;
	env[PRIOR_ENV] = prior;
	run(["write", DOMAIN, KEY, "-bool", "YES"]);
}

export function restoreMacWindowRestoration(options: Options = {}): void {
	const {
		platform = process.platform,
		env = process.env,
		run = runDefaults,
	} = options;
	if (platform !== "darwin") return;
	const prior = env[PRIOR_ENV];
	if (prior === undefined) return;
	delete env[PRIOR_ENV];
	if (prior === "absent") run(["delete", DOMAIN, KEY]);
	else run(["write", DOMAIN, KEY, "-bool", prior]);
}
