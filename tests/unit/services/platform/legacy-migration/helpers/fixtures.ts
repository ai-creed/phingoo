import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { MigrationDeps } from "../../../../../../services/platform/legacy-migration/legacy-data-migration";
import { nodeMigrationFs } from "../../../../../../services/platform/legacy-migration/migration-fs";

export const NOW = new Date("2026-12-06T10:00:00Z");
export const TS = "20261206-100000";

export function makeAppData(): string {
	return mkdtempSync(join(tmpdir(), "legacy-migration-"));
}

export function deps(overrides: Partial<MigrationDeps> = {}): MigrationDeps {
	return {
		fs: nodeMigrationFs,
		self: { pid: 1, startTime: "T1" },
		now: () => NOW,
		processStartTime: () => null,
		isLegacyAppRunning: () => false,
		log: () => {},
		...overrides,
	};
}

export function put(path: string, content: string): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, content);
}

/** Relative path -> content of a populated user-data folder (inner `ai-14all/`). */
export function userDataFiles(tag: string): Record<string, string> {
	return {
		"workspace-state.json": `{"ws":"${tag}"}`,
		"settings.json": `{"s":"${tag}"}`,
		"ai-14all/xbp/identity.enc": `id-${tag}`,
		"ai-14all/xbp/paired-device.enc": `pd-${tag}`,
		"ai-14all/xbp/push-token.enc": `pt-${tag}`,
		"ai-14all/xbp/audit.jsonl": `audit-${tag}`,
		"ai-14all/mcp-port": "4242",
	};
}

/** Writes `files` (relative path -> content) under `dir`. */
export function putAll(dir: string, files: Record<string, string>): void {
	for (const [rel, content] of Object.entries(files))
		put(join(dir, rel), content);
}

/** Seeds a populated user-data folder (old or new layout, inner `ai-14all/`). */
export function seedUserData(dir: string, tag: string): void {
	putAll(dir, userDataFiles(tag));
}
