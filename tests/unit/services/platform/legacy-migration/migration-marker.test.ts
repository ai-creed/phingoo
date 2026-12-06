import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	isMigrated,
	markerPath,
	readMarker,
	writeMarker,
	type MigrationMarker,
} from "../../../../../services/platform/legacy-migration/migration-marker";
import { nodeMigrationFs } from "../../../../../services/platform/legacy-migration/migration-fs";

function makeNewDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "marker-"));
	mkdirSync(join(dir, "phingoo"), { recursive: true });
	return dir;
}

describe("migration marker", () => {
	it("round-trips a marker", () => {
		const newDir = makeNewDir();
		const inner = join(newDir, "phingoo");
		const marker: MigrationMarker = {
			from: "ai-14all",
			completedAt: "2026-12-06T00:00:00.000Z",
			noticesShown: ["a"],
		};
		writeMarker(nodeMigrationFs, inner, marker);
		expect(markerPath(inner)).toBe(join(inner, "legacy-migration.json"));
		expect(readMarker(nodeMigrationFs, inner)).toEqual(marker);
		expect(isMigrated(nodeMigrationFs, newDir)).toBe(true);
	});

	it("is not migrated without the marker file", () => {
		expect(isMigrated(nodeMigrationFs, makeNewDir())).toBe(false);
	});

	it("treats a corrupt marker as migrated with empty contents", () => {
		const newDir = makeNewDir();
		const inner = join(newDir, "phingoo");
		writeFileSync(markerPath(inner), "{");
		expect(isMigrated(nodeMigrationFs, newDir)).toBe(true);
		expect(readMarker(nodeMigrationFs, inner).noticesShown).toEqual([]);
		expect(readMarker(nodeMigrationFs, inner)).toEqual({
			from: null,
			completedAt: "",
			noticesShown: [],
		});
	});
});
