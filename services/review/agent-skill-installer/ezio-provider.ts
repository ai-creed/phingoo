import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { BundledSkill } from "./skill-asset.js";
import {
	removeInstalledSkill,
	writeAllSkills,
	type SkillInstallOutcome,
} from "./skill-version.js";

export type Deps = {
	/** The `ai-ezio` config root, e.g. `${XDG_CONFIG_HOME:-~/.config}/ai-ezio`. */
	configDir: string;
	isCliAvailable: () => Promise<boolean>;
	/** Test seam; defaults to an atomic tmp-and-rename write. */
	writeConfig?: (path: string, content: string) => Promise<void>;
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

/** A single stdio MCP server entry as stored in ezio's `mcp.json`. */
type StdioServer = {
	command: string;
	args?: string[];
	env?: Record<string, string>;
};
export type McpJson = {
	mcpServers?: Record<string, StdioServer>;
	toolPolicy?: unknown;
	hostPrivateTools?: unknown;
	[key: string]: unknown;
};

export const LEGACY_POLICY_PREFIX = "ai-14all__";
const POLICY_PREFIX = "phingoo__";

function errMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

function renamePrefix(
	value: string,
	legacyPrefix: string,
	newPrefix: string,
): string {
	return value.startsWith(legacyPrefix)
		? newPrefix + value.slice(legacyPrefix.length)
		: value;
}

/**
 * Renames `legacyPrefix` tool-policy keys and private-tool entries to
 * `newPrefix`. An existing new-prefix key wins over a legacy one. Pure.
 */
export function migrateLegacyPolicyKeys(
	config: McpJson,
	legacyPrefix: string,
	newPrefix: string,
): McpJson {
	const next: McpJson = { ...config };
	const policy = config.toolPolicy;
	if (policy !== null && typeof policy === "object" && !Array.isArray(policy)) {
		const source = policy as Record<string, unknown>;
		const migrated: Record<string, unknown> = {};
		for (const [key, value] of Object.entries(source)) {
			if (!key.startsWith(legacyPrefix)) migrated[key] = value;
		}
		for (const [key, value] of Object.entries(source)) {
			if (!key.startsWith(legacyPrefix)) continue;
			const renamed = renamePrefix(key, legacyPrefix, newPrefix);
			if (!(renamed in source)) migrated[renamed] = value;
		}
		next.toolPolicy = migrated;
	}
	const tools = config.hostPrivateTools;
	if (Array.isArray(tools)) {
		next.hostPrivateTools = [
			...new Set(
				tools.map((t) =>
					typeof t === "string" ? renamePrefix(t, legacyPrefix, newPrefix) : t,
				),
			),
		];
	}
	return next;
}

/**
 * Installs Phingoo's bundled skills + registers its MCP server for ezio.
 *
 * ezio differs from claude/codex in two ways that shape this provider:
 *  - It has no `mcp add` CLI, so registration is a direct edit of
 *    `<configDir>/mcp.json` rather than a shell-out.
 *  - Its MCP host is stdio-only (`{command, args, env}` spawned over stdio),
 *    while the app serves MCP over HTTP. So the entry can't point at the HTTP
 *    URL directly; it spawns the standard `mcp-remote` stdio->HTTP bridge:
 *    `npx -y mcp-remote <url>`.
 *
 * The merge preserves every other key ezio owns and is idempotent. A
 * malformed `mcp.json` is never overwritten: reads are strict.
 */
export class EzioProvider {
	constructor(private readonly deps: Deps) {}

	private skillDir(skillId: string): string {
		return join(this.deps.configDir, "skills", skillId);
	}

	private mcpPath(): string {
		return join(this.deps.configDir, "mcp.json");
	}

	/**
	 * Write order is load-bearing: the legacy server entry goes first, legacy
	 * skills next, then the policy-key rename, so a failure never leaves the
	 * legacy skills gone while the legacy registration survives.
	 */
	async installSkills(
		input: InstallSkillsInput,
	): Promise<SkillInstallOutcome[]> {
		if (!(await this.deps.isCliAvailable())) {
			throw new Error(
				"ai-ezio CLI is not available on PATH; install ezio or use the manual-setup snippet.",
			);
		}
		let config: McpJson;
		try {
			config = (await this.readMcpJson()) ?? {};
		} catch (err) {
			throw new Error(
				`Couldn't confirm the old ai-14all registration was removed from ezio: ${errMessage(err)}`,
			);
		}
		const servers = { ...config.mcpServers };
		delete servers[input.legacyServerName];
		config = { ...config, mcpServers: servers };
		try {
			await this.writeMcpJson(config);
		} catch (err) {
			throw new Error(
				`Couldn't confirm the old ai-14all registration was removed from ezio: ${errMessage(err)}`,
			);
		}

		for (const id of input.legacySkillIds) {
			await removeInstalledSkill(this.skillDir(id));
		}

		config = migrateLegacyPolicyKeys(
			config,
			LEGACY_POLICY_PREFIX,
			POLICY_PREFIX,
		);
		await this.writeMcpJson(config);

		config = {
			...config,
			mcpServers: {
				...config.mcpServers,
				[input.serverName]: {
					command: "npx",
					args: ["-y", "mcp-remote", input.url],
				},
			},
		};
		await this.writeMcpJson(config);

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
			let config: McpJson | null;
			try {
				config = await this.readMcpJson();
			} catch (err) {
				throw new Error(
					`Couldn't confirm the registrations were removed from ezio: mcp.json is unreadable: ${errMessage(err)}`,
				);
			}
			if (config === null) return;
			const servers = { ...config.mcpServers };
			delete servers[input.serverName];
			delete servers[input.legacyServerName];
			await this.writeMcpJson({ ...config, mcpServers: servers });
		});
		if (errors.length > 0) throw new Error(errors.join("; "));
	}

	/** Strict read: null when the file is missing; throws on read or parse failure. */
	private async readMcpJson(): Promise<McpJson | null> {
		const raw = await tryReadFile(this.mcpPath());
		if (raw === null) return null;
		const parsed: unknown = JSON.parse(raw);
		if (
			parsed === null ||
			typeof parsed !== "object" ||
			Array.isArray(parsed)
		) {
			throw new Error("top-level value is not an object");
		}
		const servers = (parsed as McpJson).mcpServers;
		if (
			servers !== undefined &&
			(servers === null ||
				typeof servers !== "object" ||
				Array.isArray(servers))
		) {
			throw new Error("mcpServers is not an object");
		}
		return parsed as McpJson;
	}

	private async writeMcpJson(config: McpJson): Promise<void> {
		const path = this.mcpPath();
		await mkdir(this.deps.configDir, { recursive: true });
		const content = `${JSON.stringify(config, null, 2)}\n`;
		await (this.deps.writeConfig ?? atomicWrite)(path, content);
	}
}

async function atomicWrite(path: string, content: string): Promise<void> {
	const tmp = `${path}.ai-14all.tmp`;
	await writeFile(tmp, content, "utf-8");
	await rename(tmp, path);
}

async function tryReadFile(path: string): Promise<string | null> {
	try {
		return await readFile(path, "utf-8");
	} catch (err) {
		if ((err as { code?: string }).code === "ENOENT") return null;
		throw err;
	}
}
