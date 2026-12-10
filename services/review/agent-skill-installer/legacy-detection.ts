import { access } from "node:fs/promises";
import { join } from "node:path";
import {
	readConfigRegistrations,
	type RegistrationSource,
} from "./registration-probe.js";

export type { RegistrationSource };

export type LegacyDetectionInput = {
	skillsDir: string;
	legacySkillIds: readonly string[];
	legacyServerName: string;
	registration: RegistrationSource;
};

/** Fail closed: only a definite ENOENT/ENOTDIR counts as absent. */
async function mayExist(path: string): Promise<boolean> {
	try {
		await access(path);
		return true;
	} catch (err) {
		const code = (err as NodeJS.ErrnoException).code;
		return code !== "ENOENT" && code !== "ENOTDIR";
	}
}

/**
 * File-based check for pre-rename remnants. Any doubt (an unreadable or
 * unparsable config) counts as "legacy present" so cleanup is offered.
 */
export async function detectLegacyInstalled(
	input: LegacyDetectionInput,
): Promise<boolean> {
	for (const id of input.legacySkillIds) {
		if (await mayExist(join(input.skillsDir, id, "SKILL.md"))) return true;
	}
	const read = await readConfigRegistrations(input.registration);
	if (read.kind === "unreadable") return true;
	if (read.kind === "ok" && read.names.includes(input.legacyServerName)) {
		return true;
	}
	return false;
}
