import { execFileSync } from "node:child_process";
import { join } from "node:path";
import type { App, BrowserWindow, Dialog } from "electron";
import {
	isLegacyAppRunning,
	processStartTime,
} from "../../services/platform/legacy-migration/legacy-app-probe.js";
import {
	type MigrationDeps,
	type MigrationNotice,
	type MigrationOutcome,
	runLegacyMigration,
} from "../../services/platform/legacy-migration/legacy-data-migration.js";
import { nodeMigrationFs } from "../../services/platform/legacy-migration/migration-fs.js";
import { ownerStartTime } from "../../services/platform/legacy-migration/migration-lock.js";
import {
	moveLegacyLogs,
	removeLegacyCodeNavCache,
} from "../../services/platform/legacy-migration/post-migration-cleanup.js";
import { acknowledgeNotices } from "../../services/platform/legacy-migration/set-aside-notices.js";
import { PRODUCT_NAME } from "../../shared/constants/brand.js";
import { readEnv } from "../../shared/env/read-env.js";

type Log = MigrationDeps["log"];

function seamAppData(env: NodeJS.ProcessEnv): string | undefined {
	return env.AI14ALL_E2E === "1" ? env.AI14ALL_E2E_APPDATA_PATH : undefined;
}

function runCommand(cmd: string, args: string[]): string {
	return execFileSync(cmd, args, {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "ignore"],
	});
}

/**
 * Home whose legacy logs/cache may be cleaned, or null to skip. Under the e2e
 * seam only the seam home qualifies, so tests never touch the operator's home.
 */
export function cleanupHome(input: {
	env: NodeJS.ProcessEnv;
	isPackaged: boolean;
	realHome: string;
}): string | null {
	const { env } = input;
	if (seamAppData(env)) return env.AI14ALL_E2E_HOME_PATH || null;
	if (readEnv("USER_DATA_PATH", env)) return null;
	return input.isPackaged ? input.realHome : null;
}

/**
 * Runs before `app.whenReady()`: migration only applies to a packaged app with
 * no userData override, or under the e2e seam, which redirects appData first.
 */
export function migrateLegacyDataAtStartup(input: {
	app: Pick<App, "isPackaged" | "getPath" | "setPath" | "setAppLogsPath">;
	env: NodeJS.ProcessEnv;
	platform: NodeJS.Platform;
	homedir: string;
	log: Log;
}): MigrationOutcome & { appData: string } {
	const { app, env, platform, log } = input;
	const seam = seamAppData(env);
	if (seam) {
		app.setPath("appData", seam);
		app.setPath("userData", join(seam, PRODUCT_NAME));
		// Electron creates the logs folder on first use; keep it off the real home.
		if (env.AI14ALL_E2E_HOME_PATH) {
			app.setAppLogsPath(
				join(env.AI14ALL_E2E_HOME_PATH, "Library", "Logs", PRODUCT_NAME),
			);
		}
	} else {
		const override = readEnv("USER_DATA_PATH", env);
		if (override) app.setPath("userData", override);
		if (override || !app.isPackaged) {
			return { kind: "proceed", notices: [], appData: app.getPath("appData") };
		}
	}

	const appData = seam ?? app.getPath("appData");
	const startTime = processStartTime(platform, process.pid, runCommand);
	const outcome = runLegacyMigration(appData, {
		fs: nodeMigrationFs,
		self: {
			pid: process.pid,
			startTime: ownerStartTime(startTime, Date.now()),
		},
		now: () => new Date(),
		processStartTime: (pid) => processStartTime(platform, pid, runCommand),
		isLegacyAppRunning: seam
			? () => env.AI14ALL_E2E_LEGACY_RUNNING === "1"
			: () => isLegacyAppRunning(platform, runCommand),
		log,
	});

	if (outcome.kind === "proceed") {
		const homedir = cleanupHome({
			env,
			isPackaged: app.isPackaged,
			realHome: input.homedir,
		});
		if (homedir !== null) {
			moveLegacyLogs({ platform, homedir, fs: nodeMigrationFs, log });
			removeLegacyCodeNavCache({ homedir, fs: nodeMigrationFs, log });
		}
	}
	return { ...outcome, appData };
}

/**
 * Shows each set-aside notice in turn and records it as shown once dismissed.
 * Under the e2e seam AI14ALL_E2E_AUTO_ACK_NOTICES skips the blocking dialog.
 */
export async function showMigrationNotices(input: {
	notices: MigrationNotice[];
	appData: string;
	window: BrowserWindow;
	dialog: Pick<Dialog, "showMessageBox">;
	env: NodeJS.ProcessEnv;
	log: Log;
}): Promise<void> {
	const autoAck =
		input.env.AI14ALL_E2E === "1" &&
		input.env.AI14ALL_E2E_AUTO_ACK_NOTICES === "1";
	for (const notice of input.notices) {
		try {
			if (!autoAck) {
				await input.dialog.showMessageBox(input.window, {
					type: "info",
					message: notice.message,
				});
			}
			acknowledgeNotices(input.appData, [notice.id], nodeMigrationFs);
		} catch (error) {
			input.log("migration.notice-failed", {
				id: notice.id,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}
}
