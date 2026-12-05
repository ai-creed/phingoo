import { join } from "node:path";
import type { BundledSkill } from "./skill-asset.js";
import {
	assertAbsentInConfig,
	parseCodexMcpListJson,
	removeAndConfirmAbsent,
	runCliWith,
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

const LEGACY_LABEL = "old ai-14all";
const CURRENT_LABEL = "Phingoo";

export class CodexProvider {
	private readonly run: RunCli;

	constructor(private readonly deps: Deps) {
		this.run = deps.runCli ?? runCliWith(deps.cliPath);
	}

	private skillDir(skillId: string): string {
		return join(this.deps.home, ".codex", "skills", skillId);
	}

	private confirmRemoved(name: string, label: string): Promise<void> {
		return removeAndConfirmAbsent(this.run, {
			providerName: "Codex",
			label,
			name,
			removeArgs: ["mcp", "remove", name],
			getArgs: ["mcp", "get", name],
			list: { args: ["mcp", "list", "--json"], parse: parseCodexMcpListJson },
		});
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
				"codex CLI is not available on PATH; install Codex or use the manual-setup snippet.",
			);
		}
		await this.confirmRemoved(input.legacyServerName, LEGACY_LABEL);
		for (const id of input.legacySkillIds) {
			await removeInstalledSkill(this.skillDir(id));
		}
		// Idempotent: a stale entry makes `mcp add` fail, so clear it first.
		await this.run(["mcp", "remove", input.serverName]);
		const added = await this.run([
			"mcp",
			"add",
			"--url",
			input.url,
			input.serverName,
		]);
		if (added.code !== 0) {
			throw new Error(added.stderr.trim() || "codex mcp add failed");
		}
		return writeAllSkills((id) => this.skillDir(id), input.skills);
	}

	async uninstall(input: UninstallInput): Promise<void> {
		const errors: string[] = [];
		const collect = async (task: () => Promise<void>) => {
			try {
				await task();
			} catch (err) {
				errors.push(err instanceof Error ? err.message : String(err));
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
				await collect(() =>
					assertAbsentInConfig(
						{
							kind: "codex-toml",
							path: join(this.deps.home, ".codex", "config.toml"),
						},
						[input.serverName, input.legacyServerName],
						"Codex",
					),
				);
			}
		});
		if (errors.length > 0) throw new Error(errors.join("; "));
	}
}
