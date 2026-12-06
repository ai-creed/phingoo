import { execFileSync } from "node:child_process";
import { createRunTmpdir } from "../global-tmpdir";

/**
 * The Electron app loads `better-sqlite3` at Electron's native ABI, but the
 * unit-test workflow leaves it built for the host-node ABI. Rebuild it for
 * Electron before launching the app so a direct `playwright test` invocation is
 * self-sufficient — without this the app cannot open any SQLite store and
 * code-nav throws `CortexIndexNotReadyError`. Mirrors the `pretest:e2e` npm
 * hook; `global-teardown.ts` restores the host ABI so `pnpm test` keeps working.
 */
/**
 * Every dev Electron.app shares the `com.github.Electron` bundle id, so apps
 * killed by tests (this suite's or another project's) build one crash history.
 * macOS then shows a modal "reopen windows?" alert from window restoration
 * (`NSPersistentUIRestorer promptToIgnorePersistentStateWithCrashHistory`)
 * before launch finishes; `ready` never fires and `firstWindow` times out.
 * Turning restoration off for the dev bundle removes the alert. Phingoo's
 * packaged bundle id is never touched.
 */
function disableMacWindowRestoration(): void {
	if (process.platform !== "darwin") return;
	execFileSync("defaults", [
		"write",
		"com.github.Electron",
		"ApplePersistenceIgnoreState",
		"-bool",
		"YES",
	]);
}

export default function globalSetup(): void {
	// The run's own temp folder; global-teardown.ts deletes it.
	createRunTmpdir();
	disableMacWindowRestoration();
	execFileSync(
		"./node_modules/.bin/electron-rebuild",
		["-f", "-w", "better-sqlite3"],
		{ stdio: "inherit" },
	);
}
