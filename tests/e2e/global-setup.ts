import { execFileSync } from "node:child_process";
import { createRunTmpdir } from "../global-tmpdir";
import { disableMacWindowRestoration } from "./fixtures/mac-window-restoration";
import {
	dropInheritedE2eSeam,
	dropInheritedUserDataPath,
} from "./fixtures/user-data-env";

/**
 * The Electron app loads `better-sqlite3` at Electron's native ABI, but the
 * unit-test workflow leaves it built for the host-node ABI. Rebuild it for
 * Electron before launching the app so a direct `playwright test` invocation is
 * self-sufficient — without this the app cannot open any SQLite store and
 * code-nav throws `CortexIndexNotReadyError`. Mirrors the `pretest:e2e` npm
 * hook; `global-teardown.ts` restores the host ABI so `pnpm test` keeps working.
 */
export default function globalSetup(): void {
	dropInheritedUserDataPath(process.env);
	dropInheritedE2eSeam(process.env);
	// The run's own temp folder; global-teardown.ts deletes it.
	createRunTmpdir();
	disableMacWindowRestoration();
	execFileSync(
		"./node_modules/.bin/electron-rebuild",
		["-f", "-w", "better-sqlite3"],
		{ stdio: "inherit" },
	);
}
