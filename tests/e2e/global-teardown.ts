import { execFileSync } from "node:child_process";
import { removeRunTmpdir } from "../global-tmpdir";
import { restoreMacWindowRestoration } from "./fixtures/mac-window-restoration";

/**
 * Restore `better-sqlite3` to the host-node ABI after the e2e run so the unit
 * suite (`pnpm test`) keeps working regardless of invocation order. Mirrors the
 * `posttest:e2e` npm hook.
 */
export default function globalTeardown(): void {
	removeRunTmpdir();
	restoreMacWindowRestoration();
	execFileSync("node", ["scripts/rebuild-better-sqlite3-host.mjs"], {
		stdio: "inherit",
	});
}
