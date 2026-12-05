// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
	mkdtemp,
	rm,
	writeFile,
	chmod,
	mkdir,
	readFile,
	stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const execMock = vi.fn();
vi.mock("node:child_process", () => ({
	execFile: (
		cmd: string,
		args: string[],
		opts: unknown,
		cb?: (...rest: unknown[]) => void,
	) => {
		const callback = (typeof opts === "function" ? opts : cb) as (
			...rest: unknown[]
		) => void;
		execMock(cmd, args, callback);
	},
}));

// Fake `claude` CLI for provider-driven installs: `mcp get` reports a missing
// server (exit 1), `mcp list` reports an empty listing, everything else succeeds.
function claudeCliOk(
	_cmd: string,
	args: string[],
	cb: (...rest: unknown[]) => void,
) {
	if (args[0] === "mcp" && args[1] === "get") {
		cb(Object.assign(new Error("not found"), { code: 1 }), "", "");
	} else if (args[0] === "mcp" && args[1] === "list") {
		cb(
			null,
			"No MCP servers configured. Use `claude mcp add` to add a server.\n",
			"",
		);
	} else {
		cb(null, "", "");
	}
}

import {
	AgentSkillInstaller,
	type AgentProvider,
	type ProviderFactory,
} from "../../../services/review/agent-skill-installer/index.js";
import {
	BUNDLED_SKILL_IDS,
	REVIEW_SKILL_ID,
} from "../../../services/review/agent-skill-installer/skill-asset.js";
import { ClaudeProvider } from "../../../services/review/agent-skill-installer/claude-provider.js";
import { CodexProvider } from "../../../services/review/agent-skill-installer/codex-provider.js";
import { EzioProvider } from "../../../services/review/agent-skill-installer/ezio-provider.js";
import {
	CORRUPT_JOURNAL_ERROR,
	InstallAttemptStore,
} from "../../../services/review/agent-skill-installer/install-attempt-store.js";
import type {
	CliResult,
	RunCli,
} from "../../../services/review/agent-skill-installer/registration-probe.js";
import type { ProviderId } from "../../../shared/contracts/agent-install.js";

// Restrict fs.access to paths inside `d` only, so absolute fixed-candidate
// paths (e.g. /opt/homebrew/bin/claude) don't match on dev machines.
function accessInsideDir(d: string) {
	return async (p: string) => {
		if (!p.startsWith(d)) throw new Error("ENOENT");
		const { access: realAccess } = await import("node:fs/promises");
		return realAccess(p);
	};
}

// Stub every bundled skill asset under the resources dir so loadBundledSkills
// resolves both skills from the canonical assets/agent-skills layout.
async function stubBundledSkills(dir: string) {
	for (const id of BUNDLED_SKILL_IDS) {
		await mkdir(join(dir, "resources", "agent-skills", id), {
			recursive: true,
		});
		await writeFile(
			join(dir, "resources", "agent-skills", id, "SKILL.md"),
			`body of ${id}`,
			"utf-8",
		);
	}
}

describe("AgentSkillInstaller (detection + override)", () => {
	let dir: string;
	let prevXdg: string | undefined;
	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), "installer-"));
		// Pin ezio's config root inside the temp dir so the XDG-based resolution is
		// deterministic regardless of the dev machine's environment.
		prevXdg = process.env.XDG_CONFIG_HOME;
		process.env.XDG_CONFIG_HOME = join(dir, "xdg");
		execMock.mockReset();
	});
	afterEach(async () => {
		if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME;
		else process.env.XDG_CONFIG_HOME = prevXdg;
		await rm(dir, { recursive: true, force: true });
	});

	function newInstaller() {
		return new AgentSkillInstaller({
			home: dir,
			resourcesPath: join(dir, "resources"),
			userDataPath: dir,
			getMcpUrl: () => "http://127.0.0.1:9999",
			_access: accessInsideDir(dir),
		});
	}

	it("listProviders surfaces cliPath and cliSource for an override", async () => {
		const cliBin = join(dir, "claude-bin");
		await writeFile(cliBin, "#!/bin/sh\n", "utf-8");
		await chmod(cliBin, 0o755);
		execMock.mockImplementation(claudeCliOk);
		const installer = newInstaller();
		await installer.setOverride("claude-code", cliBin);
		const result = await installer.listProviders();
		const claude = result.providers.find((p) => p.id === "claude-code")!;
		expect(claude.cliAvailable).toBe(true);
		expect(claude.cliPath).toBe(cliBin);
		expect(claude.cliSource).toBe("override");
	});

	it("install passes the override cliPath to execFile", async () => {
		const cliBin = join(dir, "claude-bin");
		await writeFile(cliBin, "#!/bin/sh\n", "utf-8");
		await chmod(cliBin, 0o755);
		await stubBundledSkills(dir);
		execMock.mockImplementation(claudeCliOk);
		const installer = newInstaller();
		await installer.setOverride("claude-code", cliBin);
		const res = await installer.install(["claude-code"]);
		expect(res[0].ok).toBe(true);
		const cmds = execMock.mock.calls.map((c) => c[0]);
		expect(cmds).toContain(cliBin);
	});

	it("install writes BOTH bundled skills for claude-code", async () => {
		const cliBin = join(dir, "claude-bin");
		await writeFile(cliBin, "#!/bin/sh\n", "utf-8");
		await chmod(cliBin, 0o755);
		await stubBundledSkills(dir);
		execMock.mockImplementation(claudeCliOk);
		const installer = newInstaller();
		await installer.setOverride("claude-code", cliBin);
		const res = await installer.install(["claude-code"]);
		expect(res[0].ok).toBe(true);
		const fixReview = await readFile(
			join(dir, ".claude", "skills", "phingoo-fix-review", "SKILL.md"),
			"utf-8",
		);
		const sessionStatus = await readFile(
			join(dir, ".claude", "skills", "phingoo-session-status", "SKILL.md"),
			"utf-8",
		);
		expect(fixReview).toBe("body of phingoo-fix-review");
		expect(sessionStatus).toBe("body of phingoo-session-status");
	});

	it("install writes BOTH bundled skills for codex", async () => {
		const cliBin = join(dir, "codex-bin");
		await writeFile(cliBin, "#!/bin/sh\n", "utf-8");
		await chmod(cliBin, 0o755);
		await stubBundledSkills(dir);
		// Codex cleanup probes the legacy registration: `get` must report it
		// missing (exit 1) and `list --json` must parse to an empty list.
		execMock.mockImplementation((_cmd, args: string[], cb) => {
			if (args[1] === "get") {
				cb(Object.assign(new Error("not found"), { code: 1 }), "", "");
			} else if (args[1] === "list") {
				cb(null, "[]", "");
			} else {
				cb(null, "", "");
			}
		});
		const installer = newInstaller();
		await installer.setOverride("codex", cliBin);
		const res = await installer.install(["codex"]);
		expect(res[0].ok).toBe(true);
		const fixReview = await readFile(
			join(dir, ".codex", "skills", "phingoo-fix-review", "SKILL.md"),
			"utf-8",
		);
		const sessionStatus = await readFile(
			join(dir, ".codex", "skills", "phingoo-session-status", "SKILL.md"),
			"utf-8",
		);
		expect(fixReview).toBe("body of phingoo-fix-review");
		expect(sessionStatus).toBe("body of phingoo-session-status");
	});

	it("listProviders includes an ezio row reflecting CLI availability", async () => {
		const cliBin = join(dir, "ai-ezio-bin");
		await writeFile(cliBin, "#!/bin/sh\n", "utf-8");
		await chmod(cliBin, 0o755);
		execMock.mockImplementation((_cmd, _args, cb) =>
			cb(null, { stdout: "", stderr: "" }),
		);
		const installer = newInstaller();
		await installer.setOverride("ezio", cliBin);
		const result = await installer.listProviders();
		const ezio = result.providers.find((p) => p.id === "ezio");
		expect(ezio).toBeDefined();
		expect(ezio!.displayName).toBe("ezio");
		expect(ezio!.cliAvailable).toBe(true);
		expect(ezio!.cliPath).toBe(cliBin);
	});

	it("install registers the mcp-remote bridge + writes skills for ezio", async () => {
		const cliBin = join(dir, "ai-ezio-bin");
		await writeFile(cliBin, "#!/bin/sh\n", "utf-8");
		await chmod(cliBin, 0o755);
		await stubBundledSkills(dir);
		execMock.mockImplementation((_cmd, _args, cb) =>
			cb(null, { stdout: "", stderr: "" }),
		);
		const installer = newInstaller();
		await installer.setOverride("ezio", cliBin);
		const res = await installer.install(["ezio"]);
		expect(res[0].ok).toBe(true);
		// ezio registration is a direct file write (no CLI), so getMcpUrl()'s URL
		// is wrapped in the mcp-remote stdio bridge inside ezio's mcp.json.
		const ezioCfg = join(process.env.XDG_CONFIG_HOME!, "ai-ezio");
		const mcp = JSON.parse(await readFile(join(ezioCfg, "mcp.json"), "utf-8"));
		expect(mcp.mcpServers["phingoo"]).toEqual({
			command: "npx",
			args: ["-y", "mcp-remote", "http://127.0.0.1:9999"],
		});
		const skill = await readFile(
			join(ezioCfg, "skills", "phingoo-fix-review", "SKILL.md"),
			"utf-8",
		);
		expect(skill).toBe("body of phingoo-fix-review");
	});

	it("install fails for a provider when detection returns null", async () => {
		// no override, no PATH (`which` rejects), no fixed candidates, no shell
		execMock.mockImplementation((_cmd, _args, cb) =>
			cb(new Error("not found")),
		);
		const installer = newInstaller();
		const res = await installer.install(["claude-code"]);
		expect(res[0].ok).toBe(false);
		expect(res[0].message).toMatch(/claude CLI is not available/i);
	});

	it("uninstall succeeds even when detection returns null", async () => {
		// CLI unavailable but skill directory removal should still proceed.
		// execMock will reject for `which`, `$SHELL -ilc`, and `claude mcp remove`;
		// the provider skips `mcp remove` when isCliAvailable() returns false, so
		// the only execMock calls are the detection probes — all rejected → null detection.
		execMock.mockImplementation((_cmd, _args, cb) =>
			cb(new Error("not found")),
		);
		const installer = newInstaller();
		const res = await installer.uninstall(["claude-code"]);
		expect(res[0].ok).toBe(true);
		expect(res[0].message).toBeNull();
	});

	it("setOverride rejects directories", async () => {
		const installer = newInstaller();
		await expect(installer.setOverride("claude-code", dir)).rejects.toThrow(
			/not a regular file/i,
		);
	});

	it("setOverride rejects missing paths", async () => {
		const installer = newInstaller();
		await expect(
			installer.setOverride("claude-code", join(dir, "no-such-file")),
		).rejects.toThrow(/does not exist/i);
	});
});

describe("AgentSkillInstaller (version guard)", () => {
	let dir: string;
	let prevXdg: string | undefined;
	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), "installer-guard-"));
		prevXdg = process.env.XDG_CONFIG_HOME;
		process.env.XDG_CONFIG_HOME = join(dir, "xdg");
		execMock.mockReset();
	});
	afterEach(async () => {
		if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME;
		else process.env.XDG_CONFIG_HOME = prevXdg;
		await rm(dir, { recursive: true, force: true });
	});

	function newInstaller() {
		return new AgentSkillInstaller({
			home: dir,
			resourcesPath: join(dir, "resources"),
			userDataPath: dir,
			getMcpUrl: () => "http://127.0.0.1:9999",
			_access: accessInsideDir(dir),
		});
	}

	function versionedSkillMd(version: string | null, body: string): string {
		const versionLine = version === null ? "" : `version: ${version}\n`;
		return `---\nname: stub\n${versionLine}---\n\n${body}\n`;
	}

	async function stubBundled(version: string | null) {
		for (const id of BUNDLED_SKILL_IDS) {
			await mkdir(join(dir, "resources", "agent-skills", id), {
				recursive: true,
			});
			await writeFile(
				join(dir, "resources", "agent-skills", id, "SKILL.md"),
				versionedSkillMd(version, `bundled ${id}`),
				"utf-8",
			);
		}
	}

	async function seedInstalled(version: string | null, body: string) {
		for (const id of BUNDLED_SKILL_IDS) {
			const d = join(dir, ".claude", "skills", id);
			await mkdir(d, { recursive: true });
			await writeFile(
				join(d, "SKILL.md"),
				versionedSkillMd(version, body),
				"utf-8",
			);
		}
	}

	async function readInstalled(id: string) {
		return readFile(join(dir, ".claude", "skills", id, "SKILL.md"), "utf-8");
	}

	async function installedMtimes(): Promise<number[]> {
		const out: number[] = [];
		for (const id of BUNDLED_SKILL_IDS) {
			out.push(
				(await stat(join(dir, ".claude", "skills", id, "SKILL.md"))).mtimeMs,
			);
		}
		return out;
	}

	async function installClaude() {
		const cliBin = join(dir, "claude-bin");
		await writeFile(cliBin, "#!/bin/sh\n", "utf-8");
		await chmod(cliBin, 0o755);
		execMock.mockImplementation(claudeCliOk);
		const installer = newInstaller();
		await installer.setOverride("claude-code", cliBin);
		return installer.install(["claude-code"]);
	}

	it("installs both skills when the destination is missing (null message)", async () => {
		await stubBundled("0.1.0");
		const res = await installClaude();
		expect(res[0]).toEqual({ id: "claude-code", ok: true, message: null });
		expect(await readInstalled("phingoo-fix-review")).toBe(
			versionedSkillMd("0.1.0", "bundled phingoo-fix-review"),
		);
	});

	it("upgrades in place when the bundled version is newer", async () => {
		await stubBundled("0.1.0");
		await seedInstalled("0.0.9", "old local body");
		const res = await installClaude();
		expect(res[0].message).toBeNull();
		expect(await readInstalled("phingoo-session-status")).toBe(
			versionedSkillMd("0.1.0", "bundled phingoo-session-status"),
		);
	});

	it("skips equal versions and reports Already up to date, zero writes", async () => {
		await stubBundled("0.1.0");
		await seedInstalled("0.1.0", "locally calibrated body");
		const before = await installedMtimes();
		const res = await installClaude();
		expect(res[0].ok).toBe(true);
		expect(res[0].message).toBe("Already up to date");
		expect(await readInstalled("phingoo-fix-review")).toBe(
			versionedSkillMd("0.1.0", "locally calibrated body"),
		);
		// Zero writes: not even a same-bytes rewrite (mtime must not move).
		expect(await installedMtimes()).toEqual(before);
	});

	it("never downgrades: older bundled is skipped and reported", async () => {
		await stubBundled("0.1.0");
		await seedInstalled("0.2.0", "newer local body");
		const before = await installedMtimes();
		const res = await installClaude();
		expect(res[0].ok).toBe(true);
		expect(res[0].message).toMatch(/skipped — newer version installed/);
		expect(await readInstalled("phingoo-fix-review")).toBe(
			versionedSkillMd("0.2.0", "newer local body"),
		);
		// Zero writes: not even a same-bytes rewrite (mtime must not move).
		expect(await installedMtimes()).toEqual(before);
	});

	it("overwrites an installed copy that has no version field", async () => {
		await stubBundled("0.1.0");
		await seedInstalled(null, "legacy unversioned body");
		const res = await installClaude();
		expect(res[0].message).toBeNull();
		expect(await readInstalled("phingoo-fix-review")).toBe(
			versionedSkillMd("0.1.0", "bundled phingoo-fix-review"),
		);
	});

	it("reports mixed outcomes per skill", async () => {
		await stubBundled("0.1.0");
		// Seed only the first skill (equal version); leave the second missing.
		const d = join(dir, ".claude", "skills", "phingoo-fix-review");
		await mkdir(d, { recursive: true });
		await writeFile(
			join(d, "SKILL.md"),
			versionedSkillMd("0.1.0", "seeded"),
			"utf-8",
		);
		const res = await installClaude();
		expect(res[0].message).toBe(
			"phingoo-fix-review: up to date; phingoo-session-status: installed",
		);
	});
});

// Fake CLI for real Claude/Codex providers: `mcp get` reports missing (exit 1),
// `mcp list --json` an empty listing, everything else succeeds. `answer` may
// override any call by returning a result.
function fakeCli(answer?: (args: string[]) => CliResult | undefined): RunCli {
	return async (args) => {
		const custom = answer?.(args);
		if (custom) return custom;
		if (args[1] === "get") return { code: 1, stdout: "", stderr: "" };
		if (args[1] === "list") return { code: 0, stdout: "[]", stderr: "" };
		return { code: 0, stdout: "", stderr: "" };
	};
}

function fakeProvider(overrides: Partial<AgentProvider> = {}) {
	return {
		installSkills: vi.fn<AgentProvider["installSkills"]>(async () => []),
		uninstall: vi.fn<AgentProvider["uninstall"]>(async () => {}),
		...overrides,
	};
}

describe("AgentSkillInstaller (install-attempt journal)", () => {
	let dir: string;
	let prevXdg: string | undefined;
	let mcpUrl: string | null;
	let locked: string[];

	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), "installer-journal-"));
		prevXdg = process.env.XDG_CONFIG_HOME;
		process.env.XDG_CONFIG_HOME = join(dir, "xdg");
		mcpUrl = "http://127.0.0.1:9999";
		locked = [];
		execMock.mockReset();
		// Detection without an override finds nothing: `which`/`$SHELL` reject.
		execMock.mockImplementation((_cmd, _args, cb) =>
			cb(new Error("not found")),
		);
		await stubBundledSkills(dir);
	});
	afterEach(async () => {
		for (const d of locked) await chmod(d, 0o755);
		if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME;
		else process.env.XDG_CONFIG_HOME = prevXdg;
		await rm(dir, { recursive: true, force: true });
	});

	const ezioCfg = () => join(dir, "xdg", "ai-ezio");
	const journalPath = () => join(dir, "ai-14all", "install-attempts.json");
	const skillsDir = (id: ProviderId) =>
		id === "claude-code"
			? join(dir, ".claude", "skills")
			: id === "codex"
				? join(dir, ".codex", "skills")
				: join(ezioCfg(), "skills");

	function newInstaller(
		opts: { factory?: ProviderFactory; store?: InstallAttemptStore } = {},
	) {
		return new AgentSkillInstaller({
			home: dir,
			resourcesPath: join(dir, "resources"),
			userDataPath: dir,
			getMcpUrl: () => mcpUrl,
			_access: accessInsideDir(dir),
			_providerFactory: opts.factory,
			_attemptStore: opts.store,
		});
	}

	const fakeFactory =
		(providers: Partial<Record<ProviderId, AgentProvider>>): ProviderFactory =>
		(id) =>
			providers[id] ?? fakeProvider();
	const codexWith =
		(runCli: RunCli): ProviderFactory =>
		(_id, ctx) =>
			new CodexProvider({ home: dir, ...ctx, runCli });
	const claudeWith =
		(runCli: RunCli): ProviderFactory =>
		(_id, ctx) =>
			new ClaudeProvider({ home: dir, ...ctx, runCli });

	async function giveCli(installer: AgentSkillInstaller, ...ids: ProviderId[]) {
		for (const id of ids) {
			const bin = join(dir, `${id}-bin`);
			await writeFile(bin, "#!/bin/sh\n", "utf-8");
			await chmod(bin, 0o755);
			await installer.setOverride(id, bin);
		}
	}

	async function seedSkill(id: ProviderId, skillId: string) {
		const d = join(skillsDir(id), skillId);
		await mkdir(d, { recursive: true });
		await writeFile(join(d, "SKILL.md"), "seeded", "utf-8");
	}

	async function lockDir(d: string) {
		await mkdir(d, { recursive: true });
		await chmod(d, 0o500);
		locked.push(d);
	}

	async function seedJournal(content: string) {
		await mkdir(join(dir, "ai-14all"), { recursive: true });
		await writeFile(journalPath(), content, "utf-8");
	}

	async function readJournal(): Promise<
		Record<string, { error: string | null }>
	> {
		try {
			return JSON.parse(await readFile(journalPath(), "utf-8"));
		} catch {
			return {};
		}
	}

	async function row(installer: AgentSkillInstaller, id: ProviderId) {
		const { providers } = await installer.listProviders();
		return providers.find((p) => p.id === id)!;
	}

	async function incompleteIds(installer: AgentSkillInstaller) {
		const { providers } = await installer.listProviders();
		return providers.filter((p) => p.installIncomplete).map((p) => p.id);
	}

	async function expectRecordedFailure(
		installer: AgentSkillInstaller,
		result: { id: ProviderId; ok: boolean; message: string | null },
		pattern: RegExp,
	) {
		expect(result.ok).toBe(false);
		expect(result.message).toMatch(pattern);
		expect((await readJournal())[result.id]?.error).toBe(result.message);
		const r = await row(installer, result.id);
		expect(r.installIncomplete).toBe(true);
		expect(r.lastInstallError).toBe(result.message);
		return r;
	}

	describe("detection", () => {
		const legacyRegistration = JSON.stringify({
			mcpServers: { "ai-14all": { command: "x" } },
		});
		const remnants: Array<[string, ProviderId, () => Promise<unknown>]> = [
			[
				"claude legacy review skill",
				"claude-code",
				() => seedSkill("claude-code", "ai-14all-fix-review"),
			],
			[
				"claude legacy session-status skill",
				"claude-code",
				() => seedSkill("claude-code", "ai-14all-session-status"),
			],
			[
				"claude ~/.claude.json registration",
				"claude-code",
				() => writeFile(join(dir, ".claude.json"), legacyRegistration),
			],
			[
				"unparsable ~/.claude.json",
				"claude-code",
				() => writeFile(join(dir, ".claude.json"), "{nope"),
			],
			[
				"codex legacy review skill",
				"codex",
				() => seedSkill("codex", "ai-14all-fix-review"),
			],
			[
				"codex config.toml registration",
				"codex",
				() =>
					writeFile(
						join(dir, ".codex", "config.toml"),
						'[mcp_servers."ai-14all"]\nurl = "http://x"\n',
					),
			],
			[
				"unparsable config.toml",
				"codex",
				() => writeFile(join(dir, ".codex", "config.toml"), "[[[ nope"),
			],
			[
				"ezio legacy session-status skill",
				"ezio",
				() => seedSkill("ezio", "ai-14all-session-status"),
			],
			[
				"ezio mcp.json registration",
				"ezio",
				() => writeFile(join(ezioCfg(), "mcp.json"), legacyRegistration),
			],
			[
				"ezio legacy toolPolicy key",
				"ezio",
				() =>
					writeFile(
						join(ezioCfg(), "mcp.json"),
						JSON.stringify({
							toolPolicy: { "ai-14all__list_pending_reviews": "allow" },
						}),
					),
			],
			[
				"ezio legacy hostPrivateTools entry",
				"ezio",
				() =>
					writeFile(
						join(ezioCfg(), "mcp.json"),
						JSON.stringify({ hostPrivateTools: ["ai-14all__x"] }),
					),
			],
		];

		it.each(remnants)(
			"%s alongside a Phingoo skill → legacyInstalled",
			async (_label, id, seed) => {
				await seedSkill(id, REVIEW_SKILL_ID);
				await seed();
				const r = await row(newInstaller(), id);
				expect(r).toMatchObject({
					installed: true,
					legacyInstalled: true,
					installIncomplete: false,
					lastInstallError: null,
				});
			},
		);

		it("Phingoo-only providers read connected with no legacy", async () => {
			for (const id of ["claude-code", "codex", "ezio"] as const) {
				await seedSkill(id, REVIEW_SKILL_ID);
			}
			await writeFile(
				join(ezioCfg(), "mcp.json"),
				JSON.stringify({
					mcpServers: { phingoo: { command: "npx" } },
					toolPolicy: { phingoo__list_pending_reviews: "allow" },
				}),
			);
			const { providers } = await newInstaller().listProviders();
			for (const p of providers) {
				expect(p).toMatchObject({
					installed: true,
					legacyInstalled: false,
					installIncomplete: false,
					lastInstallError: null,
				});
			}
		});

		it("a journal entry reads installIncomplete with its error", async () => {
			await seedJournal(
				JSON.stringify({ codex: { startedAt: "t", error: "boom" } }),
			);
			const installer = newInstaller();
			expect(await row(installer, "codex")).toMatchObject({
				installIncomplete: true,
				lastInstallError: "boom",
			});
			expect(await row(installer, "claude-code")).toMatchObject({
				installIncomplete: false,
				lastInstallError: null,
			});
		});

		it("rows still parse against ListProvidersResponseSchema", async () => {
			const { ListProvidersResponseSchema } =
				await import("../../../shared/contracts/agent-install.js");
			const { providers } = await newInstaller().listProviders();
			expect(() =>
				ListProvidersResponseSchema.parse({
					providers,
					mcp: { port: null, bindError: null },
				}),
			).not.toThrow();
		});
	});

	describe("install step-failure matrix", () => {
		it("an indeterminate legacy probe fails and is recorded", async () => {
			const installer = newInstaller({
				factory: codexWith(
					fakeCli((args) =>
						args[1] === "list"
							? { code: 0, stdout: "not json", stderr: "" }
							: undefined,
					),
				),
			});
			await giveCli(installer, "codex");
			const [res] = await installer.install(["codex"]);
			await expectRecordedFailure(
				installer,
				res,
				/old ai-14all registration was removed from Codex: unrecognised list output/,
			);
		});

		it.skipIf(process.getuid?.() === 0)(
			"both-present seed: legacy session-status removal failing is recorded",
			async () => {
				await seedSkill("claude-code", REVIEW_SKILL_ID);
				await seedSkill("claude-code", "ai-14all-fix-review");
				await seedSkill("claude-code", "ai-14all-session-status");
				await lockDir(
					join(skillsDir("claude-code"), "ai-14all-session-status"),
				);
				const installer = newInstaller({ factory: claudeWith(fakeCli()) });
				await giveCli(installer, "claude-code");
				const [res] = await installer.install(["claude-code"]);
				const r = await expectRecordedFailure(installer, res, /EACCES/);
				expect(r.installed).toBe(true);
				expect(r.legacyInstalled).toBe(true);
			},
		);

		it("ezio policy write failing after legacy skill cleanup is recorded", async () => {
			await mkdir(ezioCfg(), { recursive: true });
			await writeFile(
				join(ezioCfg(), "mcp.json"),
				JSON.stringify({
					mcpServers: { "ai-14all": { command: "x" } },
					toolPolicy: { "ai-14all__list_pending_reviews": "allow" },
				}),
			);
			await seedSkill("ezio", "ai-14all-fix-review");
			await seedSkill("ezio", "ai-14all-session-status");
			let writes = 0;
			const installer = newInstaller({
				factory: (_id, ctx) =>
					new EzioProvider({
						configDir: ezioCfg(),
						isCliAvailable: ctx.isCliAvailable,
						writeConfig: async (path, content) => {
							writes += 1;
							if (writes === 2) throw new Error("policy write failed");
							await writeFile(path, content, "utf-8");
						},
					}),
			});
			await giveCli(installer, "ezio");
			const [res] = await installer.install(["ezio"]);
			const r = await expectRecordedFailure(
				installer,
				res,
				/policy write failed/,
			);
			expect(r.legacyInstalled).toBe(true);
			for (const id of ["ai-14all-fix-review", "ai-14all-session-status"]) {
				await expect(
					stat(join(skillsDir("ezio"), id, "SKILL.md")),
				).rejects.toThrow(/ENOENT/);
			}
		});

		it("add failing keeps a pre-existing Phingoo SKILL.md and is recorded", async () => {
			await seedSkill("codex", REVIEW_SKILL_ID);
			const installer = newInstaller({
				factory: codexWith(
					fakeCli((args) =>
						args[1] === "add"
							? { code: 1, stdout: "", stderr: "add exploded" }
							: undefined,
					),
				),
			});
			await giveCli(installer, "codex");
			const [res] = await installer.install(["codex"]);
			const r = await expectRecordedFailure(installer, res, /add exploded/);
			expect(r.installed).toBe(true);
			expect(
				await readFile(
					join(skillsDir("codex"), REVIEW_SKILL_ID, "SKILL.md"),
					"utf-8",
				),
			).toBe("seeded");
		});

		it.skipIf(process.getuid?.() === 0)(
			"session-status write failing is recorded",
			async () => {
				await lockDir(join(skillsDir("claude-code"), "phingoo-session-status"));
				const installer = newInstaller({ factory: claudeWith(fakeCli()) });
				await giveCli(installer, "claude-code");
				const [res] = await installer.install(["claude-code"]);
				const r = await expectRecordedFailure(
					installer,
					res,
					/Couldn't write skills: phingoo-session-status/,
				);
				expect(r.installed).toBe(true);
			},
		);

		it("a crash (entry with error: null) reads incomplete", async () => {
			await seedSkill("claude-code", REVIEW_SKILL_ID);
			await seedJournal(
				JSON.stringify({ "claude-code": { startedAt: "t", error: null } }),
			);
			expect(await row(newInstaller(), "claude-code")).toMatchObject({
				installed: true,
				installIncomplete: true,
				lastInstallError: null,
			});
		});

		it("MCP not running fails every id for the session, journal untouched", async () => {
			mcpUrl = null;
			const installer = newInstaller({ factory: fakeFactory({}) });
			const res = await installer.install(["claude-code", "codex"]);
			expect(res.every((r) => !r.ok)).toBe(true);
			expect(await readJournal()).toEqual({});
			expect(await row(installer, "codex")).toMatchObject({
				installIncomplete: true,
				lastInstallError: "MCP server is not running",
			});
			mcpUrl = "http://127.0.0.1:9999";
			await giveCli(installer, "codex");
			const [ok] = await installer.install(["codex"]);
			expect(ok.ok).toBe(true);
			expect(await incompleteIds(installer)).toEqual(["claude-code"]);
		});

		it("CLI missing fails for the session without touching the journal", async () => {
			const provider = fakeProvider();
			const installer = newInstaller({
				factory: fakeFactory({ "claude-code": provider }),
			});
			const [res] = await installer.install(["claude-code"]);
			expect(res.ok).toBe(false);
			expect(res.message).toMatch(/claude CLI is not available/);
			expect(provider.installSkills).not.toHaveBeenCalled();
			expect(await readJournal()).toEqual({});
			expect(await row(installer, "claude-code")).toMatchObject({
				installIncomplete: true,
				lastInstallError: res.message,
			});
		});
	});

	describe("journal lifecycle", () => {
		it("serializes overlapping attempts for one provider so unfinished work keeps its marker", async () => {
			// Queue-entry order of the overlapping calls is not guaranteed (each
			// loads overrides first), so assert serialization order-agnostically.
			const gates: Array<() => void> = [];
			let inFlight = 0;
			let maxInFlight = 0;
			const held = <T>(value: T) =>
				new Promise<T>((resolve) => {
					inFlight += 1;
					maxInFlight = Math.max(maxInFlight, inFlight);
					gates.push(() => {
						inFlight -= 1;
						resolve(value);
					});
				});
			const installSkills = vi.fn<AgentProvider["installSkills"]>(() =>
				held([]),
			);
			const uninstall = vi.fn<AgentProvider["uninstall"]>(() =>
				held(undefined),
			);
			const installer = newInstaller({
				factory: fakeFactory({
					codex: fakeProvider({ installSkills, uninstall }),
				}),
			});
			await giveCli(installer, "codex");

			const attempts = [
				installer.install(["codex"]),
				installer.install(["codex"]),
				installer.uninstall(["codex"]),
			];
			for (let k = 0; k < attempts.length; k++) {
				await vi.waitFor(() => expect(gates).toHaveLength(k + 1));
				// Let any unserialized attempt reach its provider call.
				await new Promise((r) => setTimeout(r, 50));
				expect(gates).toHaveLength(k + 1);
				expect(inFlight).toBe(1);
				// Whichever attempt is mid-change, a crash now must leave a marker,
				// even after earlier attempts for the same provider cleared theirs.
				expect((await readJournal()).codex).toMatchObject({ error: null });
				expect(await row(installer, "codex")).toMatchObject({
					installIncomplete: true,
				});
				gates[k]();
			}
			const results = await Promise.all(attempts);
			expect(results.map(([r]) => r.ok)).toEqual([true, true, true]);
			expect(maxInFlight).toBe(1);
			expect(await readJournal()).toEqual({});
			expect(installSkills).toHaveBeenCalledTimes(2);
			expect(uninstall).toHaveBeenCalledTimes(1);
		});

		it("an attempt for one provider does not wait on another provider", async () => {
			let releaseCodex: () => void = () => {};
			const installer = newInstaller({
				factory: fakeFactory({
					codex: fakeProvider({
						installSkills: () =>
							new Promise((resolve) => {
								releaseCodex = () => resolve([]);
							}),
					}),
				}),
			});
			await giveCli(installer, "codex", "ezio");
			const codex = installer.install(["codex"]);
			const [ezio] = await installer.install(["ezio"]);
			expect(ezio.ok).toBe(true);
			releaseCodex();
			expect((await codex)[0].ok).toBe(true);
		});

		it("success clears an earlier entry and the row reads connected", async () => {
			await seedJournal(
				JSON.stringify({ codex: { startedAt: "t", error: "old failure" } }),
			);
			const installer = newInstaller({ factory: codexWith(fakeCli()) });
			await giveCli(installer, "codex");
			const [res] = await installer.install(["codex"]);
			expect(res.ok).toBe(true);
			expect(await readJournal()).toEqual({});
			expect(await row(installer, "codex")).toMatchObject({
				installed: true,
				legacyInstalled: false,
				installIncomplete: false,
				lastInstallError: null,
			});
		});

		it("begin throwing from a connected start touches nothing and is session-only", async () => {
			await seedSkill("claude-code", REVIEW_SKILL_ID);
			const store = new InstallAttemptStore(journalPath());
			vi.spyOn(store, "begin").mockRejectedValueOnce(
				new Error("journal locked"),
			);
			const provider = fakeProvider();
			const installer = newInstaller({
				factory: fakeFactory({ "claude-code": provider }),
				store,
			});
			await giveCli(installer, "claude-code");
			const [res] = await installer.install(["claude-code"]);
			expect(res).toEqual({
				id: "claude-code",
				ok: false,
				message: "journal locked",
			});
			expect(provider.installSkills).not.toHaveBeenCalled();
			expect(await readJournal()).toEqual({});
			expect(await row(installer, "claude-code")).toMatchObject({
				installed: true,
				installIncomplete: true,
				lastInstallError: "journal locked",
			});
			// Restart: nothing changed on disk, so the pre-attempt state is truthful.
			expect(await row(newInstaller(), "claude-code")).toMatchObject({
				installed: true,
				installIncomplete: false,
			});
			const [retry] = await installer.install(["claude-code"]);
			expect(retry.ok).toBe(true);
			expect(await row(installer, "claude-code")).toMatchObject({
				installIncomplete: false,
				lastInstallError: null,
			});
		});

		it("fail throwing leaves the error: null entry, still incomplete", async () => {
			const store = new InstallAttemptStore(journalPath());
			vi.spyOn(store, "fail").mockRejectedValue(new Error("disk gone"));
			const installer = newInstaller({
				factory: fakeFactory({
					codex: fakeProvider({
						installSkills: async () => {
							throw new Error("provider boom");
						},
					}),
				}),
				store,
			});
			await giveCli(installer, "codex");
			const [res] = await installer.install(["codex"]);
			expect(res).toEqual({ id: "codex", ok: false, message: "provider boom" });
			expect((await readJournal()).codex).toMatchObject({ error: null });
			expect(await row(installer, "codex")).toMatchObject({
				installIncomplete: true,
				lastInstallError: "provider boom",
			});
		});

		it("clear throwing after success reports the record gap", async () => {
			const store = new InstallAttemptStore(journalPath());
			vi.spyOn(store, "clear").mockRejectedValue(new Error("no space"));
			const installer = newInstaller({ factory: fakeFactory({}), store });
			await giveCli(installer, "codex");
			const [res] = await installer.install(["codex"]);
			expect(res).toEqual({
				id: "codex",
				ok: false,
				message:
					"Connected, but the install record couldn't be updated: no space",
			});
			expect(await row(installer, "codex")).toMatchObject({
				installIncomplete: true,
				lastInstallError: res.message,
			});
		});

		it("install passes phingoo + legacy names to each provider", async () => {
			const providers = {
				"claude-code": fakeProvider(),
				codex: fakeProvider(),
				ezio: fakeProvider(),
			};
			const ctxs: Array<{ id: ProviderId; cliPath: string }> = [];
			const installer = newInstaller({
				factory: (id, ctx) => {
					ctxs.push({ id, cliPath: ctx.cliPath });
					return providers[id];
				},
			});
			await giveCli(installer, "claude-code", "codex", "ezio");
			const res = await installer.install(["claude-code", "codex", "ezio"]);
			expect(res.every((r) => r.ok)).toBe(true);
			expect(ctxs).toEqual([
				{ id: "claude-code", cliPath: join(dir, "claude-code-bin") },
				{ id: "codex", cliPath: join(dir, "codex-bin") },
				{ id: "ezio", cliPath: join(dir, "ezio-bin") },
			]);
			for (const p of Object.values(providers)) {
				expect(p.installSkills).toHaveBeenCalledWith({
					serverName: "phingoo",
					legacyServerName: "ai-14all",
					url: "http://127.0.0.1:9999",
					skills: BUNDLED_SKILL_IDS.map((id) => ({
						id,
						content: `body of ${id}`,
					})),
					legacySkillIds: ["ai-14all-fix-review", "ai-14all-session-status"],
				});
			}
			await installer.uninstall(["codex"]);
			expect(providers.codex.uninstall).toHaveBeenCalledWith({
				serverName: "phingoo",
				legacyServerName: "ai-14all",
				skillIds: ["phingoo-fix-review", "phingoo-session-status"],
				legacySkillIds: ["ai-14all-fix-review", "ai-14all-session-status"],
			});
		});
	});

	describe("corrupt journal", () => {
		it("every provider stays incomplete until its own success", async () => {
			await seedJournal("{corrupt");
			const installer = newInstaller({ factory: fakeFactory({}) });
			await giveCli(installer, "claude-code", "codex", "ezio");
			const { providers } = await installer.listProviders();
			for (const p of providers) {
				expect(p).toMatchObject({
					installIncomplete: true,
					lastInstallError: CORRUPT_JOURNAL_ERROR,
				});
			}
			expect((await installer.install(["claude-code"]))[0].ok).toBe(true);
			expect(await incompleteIds(installer)).toEqual(["codex", "ezio"]);
			expect(await row(installer, "codex")).toMatchObject({
				lastInstallError: CORRUPT_JOURNAL_ERROR,
			});
			expect(await incompleteIds(newInstaller())).toEqual(["codex", "ezio"]);
			expect((await installer.install(["codex"]))[0].ok).toBe(true);
			expect(await incompleteIds(installer)).toEqual(["ezio"]);
		});

		it.skipIf(process.getuid?.() === 0)(
			"a materialise failure keeps the file and marks the provider for the session",
			async () => {
				await seedJournal("{corrupt");
				const provider = fakeProvider();
				const installer = newInstaller({
					factory: fakeFactory({ "claude-code": provider }),
				});
				await giveCli(installer, "claude-code");
				await lockDir(join(dir, "ai-14all"));
				const [res] = await installer.install(["claude-code"]);
				expect(res.ok).toBe(false);
				expect(res.message).toMatch(/EACCES/);
				expect(provider.installSkills).not.toHaveBeenCalled();
				expect(await readFile(journalPath(), "utf-8")).toBe("{corrupt");
				const { providers } = await installer.listProviders();
				expect(providers.map((p) => [p.id, p.lastInstallError])).toEqual([
					["claude-code", res.message],
					["codex", CORRUPT_JOURNAL_ERROR],
					["ezio", CORRUPT_JOURNAL_ERROR],
				]);
				expect(providers.every((p) => p.installIncomplete)).toBe(true);
			},
		);
	});

	describe("uninstall", () => {
		it("Codex success writes then clears the journal", async () => {
			for (const id of BUNDLED_SKILL_IDS) await seedSkill("codex", id);
			const store = new InstallAttemptStore(journalPath());
			const begin = vi.spyOn(store, "begin");
			const installer = newInstaller({
				factory: codexWith(fakeCli()),
				store,
			});
			await giveCli(installer, "codex");
			const [res] = await installer.uninstall(["codex"]);
			expect(res).toEqual({ id: "codex", ok: true, message: null });
			expect(begin).toHaveBeenCalledWith("codex");
			expect(await readJournal()).toEqual({});
			expect(await row(installer, "codex")).toMatchObject({
				installed: false,
				installIncomplete: false,
			});
		});

		it("clear throwing after a successful uninstall reports the record gap", async () => {
			const store = new InstallAttemptStore(journalPath());
			vi.spyOn(store, "clear").mockRejectedValue(new Error("no space"));
			const installer = newInstaller({
				factory: fakeFactory({}),
				store,
			});
			await giveCli(installer, "codex");
			const [res] = await installer.uninstall(["codex"]);
			expect(res).toEqual({
				id: "codex",
				ok: false,
				message:
					"Disconnected, but the install record couldn't be updated: no space",
			});
		});

		it("Codex: Phingoo still registered after remove is recorded", async () => {
			const installer = newInstaller({
				factory: codexWith(
					fakeCli((args) =>
						args[1] === "get" && args[2] === "phingoo"
							? { code: 0, stdout: "", stderr: "" }
							: undefined,
					),
				),
			});
			await giveCli(installer, "codex");
			const [res] = await installer.uninstall(["codex"]);
			await expectRecordedFailure(
				installer,
				res,
				/Phingoo registration was removed from Codex: it is still registered/,
			);
		});

		it("Codex without a CLI whose config.toml lists ai-14all is recorded", async () => {
			await mkdir(join(dir, ".codex"), { recursive: true });
			await writeFile(
				join(dir, ".codex", "config.toml"),
				'[mcp_servers."ai-14all"]\nurl = "http://x"\n',
			);
			const installer = newInstaller();
			const [res] = await installer.uninstall(["codex"]);
			await giveCli(installer, "codex");
			const r = await expectRecordedFailure(
				installer,
				res,
				/CLI is not available and .*config\.toml lists ai-14all/,
			);
			expect(r.cliAvailable).toBe(true);
		});

		it("ezio with a malformed mcp.json is recorded", async () => {
			await mkdir(ezioCfg(), { recursive: true });
			await writeFile(join(ezioCfg(), "mcp.json"), "{nope");
			const installer = newInstaller();
			await giveCli(installer, "ezio");
			const [res] = await installer.uninstall(["ezio"]);
			await expectRecordedFailure(installer, res, /mcp\.json is unreadable/);
		});
	});
});
