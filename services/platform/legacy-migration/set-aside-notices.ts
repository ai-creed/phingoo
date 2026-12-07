import { join } from "node:path";
import { deleteDisposable, isDisposable } from "./folder-classification";
import type { MigrationDeps, MigrationNotice } from "./legacy-data-migration";
import type { MigrationFs } from "./migration-fs";
import { isMigrated, readMarker, writeMarker } from "./migration-marker";

const OUTER_PREFIX = "Phingoo-before-migration-";
const INNER_PREFIX = "phingoo-before-migration-";
export const STRAY_NOTICE_ID = "stray:ai-14all";

function setAsideMessage(absolutePath: string): string {
	return `Phingoo loaded your ai-14all data. The Phingoo data that was here before is kept in ${absolutePath}.`;
}

function strayMessage(old: string): string {
	return `An ai-14all data folder at ${old} was created after the move to Phingoo; Phingoo does not read it`;
}

function innerDir(appData: string): string {
	return join(appData, "Phingoo", "phingoo");
}

function shownIds(appData: string, fs: MigrationFs): Set<string> {
	return new Set(readMarker(fs, innerDir(appData)).noticesShown);
}

/**
 * Set-aside folders whose notice has not been acknowledged yet. Each location
 * is scanned on its own, so a failure in one never drops the other's notices.
 */
export function collectPendingNotices(
	appData: string,
	fs: MigrationFs,
	log?: MigrationDeps["log"],
): MigrationNotice[] {
	const shown = shownIds(appData, fs);
	const found: MigrationNotice[] = [];
	const scan = (dir: string, relDir: string, prefix: string): void => {
		try {
			if (!fs.isDirectory(dir)) return;
			for (const name of [...fs.readdir(dir)].sort()) {
				if (!name.startsWith(prefix)) continue;
				const id = relDir === "" ? name : `${relDir}/${name}`;
				if (shown.has(id)) continue;
				found.push({ id, message: setAsideMessage(join(dir, name)) });
			}
		} catch (error) {
			log?.("migration.notices-scan-error", {
				dir,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	};
	scan(appData, "", OUTER_PREFIX);
	scan(join(appData, "Phingoo"), "Phingoo", INNER_PREFIX);
	return found;
}

/** Handles an `ai-14all` folder that reappeared after migration. */
export function applyStrayLegacyRule(
	appData: string,
	deps: MigrationDeps,
): MigrationNotice[] {
	const { fs, log } = deps;
	const old = join(appData, "ai-14all");
	const next = join(appData, "Phingoo");
	if (!isMigrated(fs, next) || !fs.exists(old)) return [];
	if (deps.isLegacyAppRunning()) return [];
	if (isDisposable(fs, old)) {
		deleteDisposable(fs, old);
		return [];
	}
	log("migration.stray-legacy", { old });
	if (shownIds(appData, fs).has(STRAY_NOTICE_ID)) return [];
	return [{ id: STRAY_NOTICE_ID, message: strayMessage(old) }];
}

/** Records shown notice ids in the marker; no-op when not migrated. */
export function acknowledgeNotices(
	appData: string,
	ids: string[],
	fs: MigrationFs,
): void {
	const inner = innerDir(appData);
	if (!isMigrated(fs, join(appData, "Phingoo"))) return;
	const marker = readMarker(fs, inner);
	const noticesShown = [...marker.noticesShown];
	for (const id of ids) if (!noticesShown.includes(id)) noticesShown.push(id);
	writeMarker(fs, inner, { ...marker, noticesShown });
}
