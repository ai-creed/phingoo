import { join } from "node:path";
import type { MigrationDeps } from "./legacy-data-migration";
import type { MigrationFs } from "./migration-fs";

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** macOS only; elsewhere logs live under userData and moved with it. */
export function moveLegacyLogs(input: {
	platform: NodeJS.Platform;
	homedir: string;
	fs: MigrationFs;
	log: MigrationDeps["log"];
}): void {
	if (input.platform !== "darwin") {
		return;
	}
	const { fs, log } = input;
	const source = join(input.homedir, "Library", "Logs", "ai-14all");
	const target = join(input.homedir, "Library", "Logs", "Phingoo");
	try {
		if (!fs.exists(source)) return;
		// An empty target is what Electron's getPath("logs") leaves behind.
		if (fs.isDirectory(target) && fs.readdir(target).length === 0) {
			fs.rmdir(target);
		}
		if (!fs.exists(target)) {
			fs.rename(source, target);
			log("migration.logs-moved", { source, target });
		}
	} catch (error) {
		log("migration.logs-move-failed", { error: errorText(error) });
	}
}

export function removeLegacyCodeNavCache(input: {
	homedir: string;
	fs: MigrationFs;
	log: MigrationDeps["log"];
}): void {
	const { fs, log } = input;
	const cache = join(input.homedir, ".cache", "ai-14all");
	try {
		if (fs.exists(cache)) {
			fs.rmTree(cache);
			log("migration.cache-removed", { cache });
		}
	} catch (error) {
		log("migration.cache-remove-failed", { error: errorText(error) });
	}
}
