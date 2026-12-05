import { access, readFile } from "node:fs/promises";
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
	/** ezio only: tool-policy prefix (e.g. `ai-14all__`) to look for in mcp.json. */
	legacyPolicyPrefix?: string;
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

function hasLegacyPolicy(doc: unknown, prefix: string): boolean {
	if (doc === null || typeof doc !== "object") return false;
	const { toolPolicy, hostPrivateTools } = doc as Record<string, unknown>;
	if (
		toolPolicy !== null &&
		typeof toolPolicy === "object" &&
		!Array.isArray(toolPolicy) &&
		Object.keys(toolPolicy).some((k) => k.startsWith(prefix))
	) {
		return true;
	}
	return (
		Array.isArray(hostPrivateTools) &&
		hostPrivateTools.some((t) => typeof t === "string" && t.startsWith(prefix))
	);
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
	if (
		input.registration.kind !== "ezio-mcp-json" ||
		input.legacyPolicyPrefix === undefined ||
		read.kind === "missing"
	) {
		return false;
	}
	try {
		const text = await readFile(input.registration.path, "utf-8");
		return hasLegacyPolicy(JSON.parse(text), input.legacyPolicyPrefix);
	} catch {
		return true;
	}
}
