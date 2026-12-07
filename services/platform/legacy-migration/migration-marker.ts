import { join } from "node:path";
import type { MigrationFs } from "./migration-fs";

export type MigrationMarker = {
	from: "ai-14all" | "phingoo-inner" | null;
	completedAt: string;
	noticesShown: string[];
};

const MARKER_FILE = "legacy-migration.json";

export function markerPath(innerDir: string): string {
	return join(innerDir, MARKER_FILE);
}

/** Presence alone means migrated; contents are never required to parse. */
export function isMigrated(fs: MigrationFs, newDir: string): boolean {
	return fs.exists(markerPath(join(newDir, "phingoo")));
}

export function readMarker(fs: MigrationFs, innerDir: string): MigrationMarker {
	const empty: MigrationMarker = {
		from: null,
		completedAt: "",
		noticesShown: [],
	};
	try {
		const raw = JSON.parse(
			fs.readFile(markerPath(innerDir)),
		) as Partial<MigrationMarker> | null;
		if (raw === null || typeof raw !== "object") return empty;
		return {
			from:
				raw.from === "ai-14all" || raw.from === "phingoo-inner"
					? raw.from
					: null,
			completedAt: typeof raw.completedAt === "string" ? raw.completedAt : "",
			noticesShown: Array.isArray(raw.noticesShown)
				? raw.noticesShown.filter((n): n is string => typeof n === "string")
				: [],
		};
	} catch {
		return empty;
	}
}

export function writeMarker(
	fs: MigrationFs,
	innerDir: string,
	marker: MigrationMarker,
): void {
	fs.writeFileAtomic(markerPath(innerDir), JSON.stringify(marker));
}
