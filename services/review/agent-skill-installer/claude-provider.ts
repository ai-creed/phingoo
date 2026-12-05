import { join } from "node:path";
import type { BundledSkill } from "./skill-asset.js";
import {
	assertAbsentInConfig,
	readConfigRegistrations,
	runCliWith,
	type RegistrationSource,
	type RunCli,
} from "./registration-probe.js";
import {
	removeInstalledSkill,
	writeAllSkills,
	type SkillInstallOutcome,
} from "./skill-version.js";

export type Deps = {
	home: string;
	cliPath: string;
	isCliAvailable: () => Promise<boolean>;
	runCli?: RunCli;
};

export type InstallSkillsInput = {
	serverName: string;
	legacyServerName: string;
	url: string;
	skills: BundledSkill[];
	legacySkillIds: readonly string[];
};

export type UninstallInput = {
	serverName: string;
	legacyServerName: string;
	skillIds: readonly string[];
	legacySkillIds: readonly string[];
};

const PROVIDER_NAME = "Claude Code";
const LEGACY_LABEL = "old ai-14all";
const CURRENT_LABEL = "Phingoo";

function errMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

export class ClaudeProvider {
	private readonly run: RunCli;

	constructor(private readonly deps: Deps) {
		this.run = deps.runCli ?? runCliWith(deps.cliPath);
	}

	private skillDir(skillId: string): string {
		return join(this.deps.home, ".claude", "skills", skillId);
	}

	private get configSource(): RegistrationSource {
		return {
			kind: "claude-json",
			path: join(this.deps.home, ".claude.json"),
		};
	}

	/**
	 * Removes the user-scope registration, then proves it is gone. `mcp get`
	 * exiting non-zero is never trusted on its own: absence must be confirmed
	 * by the user-scope entries in ~/.claude.json, because `mcp list` output is
	 * not a stable format to parse (builder-check in the test header).
	 */
	private async confirmRemoved(name: string, label: string): Promise<void> {
		const fail = (detail: string): never => {
			throw new Error(
				`Couldn't confirm the ${label} registration was removed from ${PROVIDER_NAME}: ${detail}`,
			);
		};
		try {
			await this.run(["mcp", "remove", "--scope", "user", name]);
		} catch (err) {
			fail(errMessage(err));
		}
		let got;
		try {
			got = await this.run(["mcp", "get", name]);
		} catch (err) {
			return fail(errMessage(err));
		}
		if (got.code === 0) fail("it is still registered");
		const read = await readConfigRegistrations(this.configSource);
		if (read.kind === "unreadable") fail(read.detail);
		if (read.kind === "ok" && read.names.includes(name)) {
			fail("it is still registered");
		}
	}

	/**
	 * Clears the legacy registration and skills first (any failure aborts before
	 * Phingoo is touched), registers the new server, and only then writes the
	 * Phingoo skills so a failed registration leaves no skills behind.
	 */
	async installSkills(
		input: InstallSkillsInput,
	): Promise<SkillInstallOutcome[]> {
		if (!(await this.deps.isCliAvailable())) {
			throw new Error(
				"claude CLI is not available on PATH; install Claude Code or use the manual-setup snippet.",
			);
		}
		await this.confirmRemoved(input.legacyServerName, LEGACY_LABEL);
		for (const id of input.legacySkillIds) {
			await removeInstalledSkill(this.skillDir(id));
		}
		// Idempotent: a stale entry makes `mcp add` fail, so clear it first.
		await this.run(["mcp", "remove", "--scope", "user", input.serverName]);
		const added = await this.run([
			"mcp",
			"add",
			"--transport",
			"http",
			"--scope",
			"user",
			input.serverName,
			input.url,
		]);
		if (added.code !== 0) {
			throw new Error(added.stderr.trim() || "claude mcp add failed");
		}
		return writeAllSkills((id) => this.skillDir(id), input.skills);
	}

	async uninstall(input: UninstallInput): Promise<void> {
		const errors: string[] = [];
		const collect = async (task: () => Promise<void>) => {
			try {
				await task();
			} catch (err) {
				errors.push(errMessage(err));
			}
		};
		for (const id of [...input.skillIds, ...input.legacySkillIds]) {
			await collect(() => removeInstalledSkill(this.skillDir(id)));
		}
		await collect(async () => {
			if (await this.deps.isCliAvailable()) {
				await collect(() =>
					this.confirmRemoved(input.serverName, CURRENT_LABEL),
				);
				await collect(() =>
					this.confirmRemoved(input.legacyServerName, LEGACY_LABEL),
				);
			} else {
				await assertAbsentInConfig(
					this.configSource,
					[input.serverName, input.legacyServerName],
					PROVIDER_NAME,
				);
			}
		});
		if (errors.length > 0) throw new Error(errors.join("; "));
	}
}
