import { execFile } from "node:child_process";
import { access, stat } from "node:fs/promises";
import { promisify } from "node:util";
import { join } from "node:path";
import { ClaudeProvider } from "./claude-provider.js";
import {
	CodexProvider,
	type InstallSkillsInput,
	type UninstallInput,
} from "./codex-provider.js";
import {
	EzioProvider,
	LEGACY_POLICY_PREFIX as EZIO_LEGACY_POLICY_PREFIX,
} from "./ezio-provider.js";
import { CliOverrideStore } from "./cli-override-store.js";
import {
	CORRUPT_JOURNAL_ERROR,
	InstallAttemptStore,
} from "./install-attempt-store.js";
import { detectLegacyInstalled } from "./legacy-detection.js";
import type { RegistrationSource } from "./registration-probe.js";
import {
	detectCliPath,
	type CliCmd,
	type CliSource,
	type Detection,
} from "./cli-detection.js";
import {
	BUNDLED_SKILL_IDS,
	LEGACY_SKILL_IDS,
	loadBundledSkills,
	REVIEW_SKILL_ID,
} from "./skill-asset.js";
import {
	composeInstallMessage,
	type SkillInstallOutcome,
} from "./skill-version.js";
import {
	LEGACY_MCP_SERVER_NAME,
	MCP_SERVER_NAME,
} from "../../../shared/contracts/agent-surface.js";
import {
	ProviderIdSchema,
	type ProviderId,
} from "../../../shared/contracts/agent-install.js";

const exec = promisify(execFile);

async function fileExists(path: string): Promise<boolean> {
	try {
		await access(path);
		return true;
	} catch {
		return false;
	}
}

export type ProviderRow = {
	id: ProviderId;
	displayName: string;
	cliAvailable: boolean;
	configRootDetected: boolean;
	installed: boolean;
	cliPath: string | null;
	cliSource: CliSource | "none";
	legacyInstalled: boolean;
	installIncomplete: boolean;
	lastInstallError: string | null;
};

/** The surface every provider class shares; the installer only talks to this. */
export interface AgentProvider {
	installSkills(input: InstallSkillsInput): Promise<SkillInstallOutcome[]>;
	uninstall(input: UninstallInput): Promise<void>;
}

type ProviderContext = {
	cliPath: string;
	isCliAvailable: () => Promise<boolean>;
};

export type ProviderFactory = (
	id: ProviderId,
	ctx: ProviderContext,
) => AgentProvider;

type Deps = {
	home: string;
	resourcesPath: string;
	userDataPath: string;
	getMcpUrl: () => string | null;
	/** Override `fs.access` for testing; defaults to the real implementation. */
	_access?: (path: string) => Promise<void>;
	/** Test seam; defaults to the journal under `userDataPath`. */
	_attemptStore?: InstallAttemptStore;
	/** Test seam; defaults to the real provider classes. */
	_providerFactory?: ProviderFactory;
};

type AttemptResult = { id: ProviderId; ok: boolean; message: string | null };

function errMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

const PROVIDER_CMD: Record<ProviderId, CliCmd> = {
	"claude-code": "claude",
	codex: "codex",
	ezio: "ai-ezio",
};

const DISPLAY_NAME: Record<ProviderId, string> = {
	"claude-code": "Claude Code",
	codex: "Codex",
	ezio: "ezio",
};

/**
 * ezio's config root: `${XDG_CONFIG_HOME:-<home>/.config}/ai-ezio`. This is
 * where its skills (`skills/`) and MCP registry (`mcp.json`) live, mirroring
 * the README's `Configuring MCP servers` location.
 */
function ezioConfigDir(home: string): string {
	const base = process.env.XDG_CONFIG_HOME ?? join(home, ".config");
	return join(base, "ai-ezio");
}

/** Where each provider keeps its skills, config roots and registration. */
type ProviderLayout = {
	skillsDir: string;
	configRoots: string[];
	registration: RegistrationSource;
	legacyPolicyPrefix?: string;
};

function providerLayout(id: ProviderId, home: string): ProviderLayout {
	switch (id) {
		case "claude-code":
			return {
				skillsDir: join(home, ".claude", "skills"),
				configRoots: [join(home, ".claude"), join(home, ".claude.json")],
				registration: { kind: "claude-json", path: join(home, ".claude.json") },
			};
		case "codex":
			return {
				skillsDir: join(home, ".codex", "skills"),
				configRoots: [join(home, ".codex")],
				registration: {
					kind: "codex-toml",
					path: join(home, ".codex", "config.toml"),
				},
			};
		case "ezio": {
			const cfg = ezioConfigDir(home);
			return {
				skillsDir: join(cfg, "skills"),
				configRoots: [cfg],
				registration: { kind: "ezio-mcp-json", path: join(cfg, "mcp.json") },
				legacyPolicyPrefix: EZIO_LEGACY_POLICY_PREFIX,
			};
		}
	}
}

export class AgentSkillInstaller {
	private readonly overrideStore: CliOverrideStore;
	// Exactly one store per journal path: its write queue is per-instance.
	private readonly attempts: InstallAttemptStore;
	private readonly providerFactory: ProviderFactory;
	/**
	 * Every failed attempt this session, including those that failed before a
	 * journal entry existed; a provider's later success removes it.
	 */
	private readonly failedThisSession = new Map<ProviderId, string>();
	/** Last queued attempt per provider; see runAttempt. */
	private readonly providerTails = new Map<ProviderId, Promise<void>>();

	constructor(private readonly deps: Deps) {
		this.overrideStore = new CliOverrideStore(
			join(deps.userDataPath, "ai-14all", "cli-overrides.json"),
		);
		this.attempts =
			deps._attemptStore ??
			new InstallAttemptStore(
				join(deps.userDataPath, "ai-14all", "install-attempts.json"),
			);
		this.providerFactory =
			deps._providerFactory ?? ((id, ctx) => this.createProvider(id, ctx));
	}

	private createProvider(id: ProviderId, ctx: ProviderContext): AgentProvider {
		switch (id) {
			case "claude-code":
				return new ClaudeProvider({ home: this.deps.home, ...ctx });
			case "codex":
				return new CodexProvider({ home: this.deps.home, ...ctx });
			case "ezio":
				return new EzioProvider({
					configDir: ezioConfigDir(this.deps.home),
					isCliAvailable: ctx.isCliAvailable,
				});
		}
	}

	private async detect(
		id: ProviderId,
		override: string | null,
	): Promise<Detection> {
		const accessFn = this.deps._access ?? access;
		return detectCliPath(PROVIDER_CMD[id], {
			home: this.deps.home,
			platform: process.platform,
			shell: process.env.SHELL,
			override,
			exec: async (file, args, opts) => {
				const r = await exec(file, args, opts);
				return { stdout: typeof r.stdout === "string" ? r.stdout : "" };
			},
			access: accessFn,
			// E2E isolation: restrict detection to the caller-controlled PATH so
			// stripped-PATH tests can't find (and exec) real CLIs installed at
			// fixed absolute paths on the host. See DetectDeps.pathOnly.
			pathOnly: process.env.AI14ALL_E2E === "1",
		});
	}

	async listProviders() {
		const overrides = await this.overrideStore.load();
		const journal = await this.attempts.load();
		const providers: ProviderRow[] = [];
		for (const id of ProviderIdSchema.options) {
			const detection = await this.detect(id, overrides[id] ?? null);
			const layout = providerLayout(id, this.deps.home);
			let configRootDetected = false;
			for (const root of layout.configRoots) {
				if (await fileExists(root)) {
					configRootDetected = true;
					break;
				}
			}
			const entry = journal.kind === "ok" ? journal.entries[id] : undefined;
			const sessionError = this.failedThisSession.get(id);
			providers.push({
				id,
				displayName: DISPLAY_NAME[id],
				cliAvailable: detection !== null,
				configRootDetected,
				installed: await fileExists(
					join(layout.skillsDir, REVIEW_SKILL_ID, "SKILL.md"),
				),
				cliPath: detection?.cliPath ?? null,
				cliSource: detection?.source ?? "none",
				legacyInstalled: await detectLegacyInstalled({
					skillsDir: layout.skillsDir,
					legacySkillIds: LEGACY_SKILL_IDS,
					legacyServerName: LEGACY_MCP_SERVER_NAME,
					registration: layout.registration,
					legacyPolicyPrefix: layout.legacyPolicyPrefix,
				}),
				installIncomplete:
					sessionError !== undefined ||
					journal.kind === "corrupt" ||
					entry !== undefined,
				lastInstallError:
					sessionError ??
					(journal.kind === "corrupt"
						? CORRUPT_JOURNAL_ERROR
						: (entry?.error ?? null)),
			});
		}
		return { providers };
	}

	async setOverride(id: ProviderId, path: string | null) {
		if (path !== null) {
			let info: Awaited<ReturnType<typeof stat>>;
			try {
				info = await stat(path);
			} catch {
				throw new Error(`Path does not exist: ${path}`);
			}
			if (!info.isFile()) {
				throw new Error(`Path is not a regular file: ${path}`);
			}
		}
		await this.overrideStore.set(id, path);
		// The subsequent listProviders() call re-runs detectCliPath which checks
		// file existence again. If the file was deleted between stat() above and
		// detectCliPath's access() below, the override is persisted but reports
		// cliAvailable:false — a dangling pointer. The next listProviders() call
		// will reflect the correct state, and install() will fall through detection
		// tiers as designed. No corrective action needed here.
		return this.listProviders();
	}

	async install(ids: ProviderId[]): Promise<AttemptResult[]> {
		const url = this.deps.getMcpUrl();
		if (!url) {
			return ids.map((id) =>
				this.recordFailure(id, "MCP server is not running"),
			);
		}
		const overrides = await this.overrideStore.load();
		const results: AttemptResult[] = [];
		for (const id of ids) {
			results.push(
				await this.runAttempt(id, "Connected", async () => {
					const detection = await this.detect(id, overrides[id] ?? null);
					// Fail fast before loading the bundled skill if CLI is unavailable.
					if (detection === null) {
						throw new Error(
							`${PROVIDER_CMD[id]} CLI is not available; install ${DISPLAY_NAME[id]} or set a CLI path override.`,
						);
					}
					const skills = await loadBundledSkills(this.deps.resourcesPath);
					const provider = this.providerFactory(id, {
						cliPath: detection.cliPath,
						isCliAvailable: async () => true,
					});
					return async () =>
						composeInstallMessage(
							await provider.installSkills({
								serverName: MCP_SERVER_NAME,
								legacyServerName: LEGACY_MCP_SERVER_NAME,
								url,
								skills,
								legacySkillIds: LEGACY_SKILL_IDS,
							}),
						);
				}),
			);
		}
		return results;
	}

	async uninstall(ids: ProviderId[]): Promise<AttemptResult[]> {
		const overrides = await this.overrideStore.load();
		const results: AttemptResult[] = [];
		for (const id of ids) {
			results.push(
				await this.runAttempt(id, "Disconnected", async () => {
					const detection = await this.detect(id, overrides[id] ?? null);
					// Uninstall proceeds without a CLI: providers then confirm absence
					// from the config file instead of the CLI.
					const isAvailable = detection !== null;
					const provider = this.providerFactory(id, {
						cliPath: detection?.cliPath ?? PROVIDER_CMD[id],
						isCliAvailable: async () => isAvailable,
					});
					return async () => {
						await provider.uninstall({
							serverName: MCP_SERVER_NAME,
							legacyServerName: LEGACY_MCP_SERVER_NAME,
							skillIds: BUNDLED_SKILL_IDS,
							legacySkillIds: LEGACY_SKILL_IDS,
						});
						return null;
					};
				}),
			);
		}
		return results;
	}

	/**
	 * Journal protocol for one provider: `prepare` (detection, skill loading)
	 * runs before anything is recorded; `begin` precedes the first change;
	 * the entry is cleared only after the provider call fully succeeded.
	 */
	private runAttempt(
		id: ProviderId,
		doneLabel: "Connected" | "Disconnected",
		prepare: () => Promise<() => Promise<string | null>>,
	): Promise<AttemptResult> {
		// One attempt per provider at a time: overlapping attempts share one
		// journal entry, so an earlier attempt's `clear` would erase the marker
		// of a later one still changing config. Different providers still run
		// concurrently.
		const previous = this.providerTails.get(id) ?? Promise.resolve();
		const attempt = previous.then(() =>
			this.runAttemptNow(id, doneLabel, prepare),
		);
		const tail = attempt.then(
			() => {},
			() => {},
		);
		this.providerTails.set(id, tail);
		void tail.then(() => {
			if (this.providerTails.get(id) === tail) this.providerTails.delete(id);
		});
		return attempt;
	}

	private async runAttemptNow(
		id: ProviderId,
		doneLabel: "Connected" | "Disconnected",
		prepare: () => Promise<() => Promise<string | null>>,
	): Promise<AttemptResult> {
		let run: () => Promise<string | null>;
		try {
			run = await prepare();
			await this.attempts.begin(id);
		} catch (err) {
			return this.recordFailure(id, errMessage(err));
		}
		let message: string | null;
		try {
			message = await run();
		} catch (err) {
			const msg = errMessage(err);
			// If this update fails too, the `error: null` entry still reads incomplete.
			await this.attempts.fail(id, msg).catch(() => {});
			return this.recordFailure(id, msg);
		}
		try {
			await this.attempts.clear(id);
		} catch (err) {
			return this.recordFailure(
				id,
				`${doneLabel}, but the install record couldn't be updated: ${errMessage(err)}`,
			);
		}
		this.failedThisSession.delete(id);
		return { id, ok: true, message };
	}

	private recordFailure(id: ProviderId, message: string): AttemptResult {
		this.failedThisSession.set(id, message);
		return { id, ok: false, message };
	}
}
