/**
 * E2E tests for AgentSkillInstaller.
 *
 * Historical note: this file was skipped for a Playwright+Electron preload
 * timing issue (`window.ai14all` not yet exposed at firstWindow()). The
 * active suites solved it with an explicit waitForFunction guard after
 * firstWindow() — see tests/e2e/review-comments.test.ts — which this file
 * now uses too.
 */

import {
	test,
	expect,
	_electron as electron,
	type ElectronApplication,
	type Page,
} from "@playwright/test";
import {
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
	mkdirSync,
	readFileSync,
	existsSync,
	statSync,
	chmodSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createTestRepo, type TestRepo } from "./fixtures/create-test-repo";
import { closeApp } from "./fixtures/close-app";

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/** Recognised empty listing the claude provider's probe maps to "no servers". */
const CLAUDE_EMPTY_LIST =
	"No MCP servers configured. Use `claude mcp add` to add a server.";

type ShimName = "claude" | "codex" | "ai-ezio";

/**
 * Probe-aware CLI shim: `mcp get` exits 1 (nothing registered), `mcp list`
 * prints a recognised empty listing, everything else exits 0. Optionally
 * appends its args to a log so tests can assert call order.
 */
function writeProbeShim(
	dir: string,
	name: ShimName,
	logFile: string | null,
	emptyList: string | null,
): void {
	const lines = ["#!/bin/sh"];
	if (logFile) lines.push(`echo "${name} $*" >> "${logFile}"`);
	lines.push('case "$1 $2" in', '"mcp get") exit 1 ;;');
	if (emptyList !== null) {
		lines.push(`"mcp list") echo '${emptyList}'; exit 0 ;;`);
	}
	lines.push("esac", "exit 0", "");
	writeFileSync(join(dir, name), lines.join("\n"), { mode: 0o755 });
}

function writeProbeShims(
	dir: string,
	names: readonly ShimName[],
	logFile: string | null,
): void {
	for (const name of names) {
		writeProbeShim(
			dir,
			name,
			logFile,
			name === "claude" ? CLAUDE_EMPTY_LIST : name === "codex" ? "[]" : null,
		);
	}
}

// ---------------------------------------------------------------------------
// Test 1: CLI-present — install succeeds and SKILL.md is written
// ---------------------------------------------------------------------------

test.describe.serial("AgentSkillInstaller — CLI-present path", () => {
	let app: ElectronApplication | undefined;
	let page: Page;
	let testRepo: TestRepo;
	let persistedStateDir: string;
	let persistedStatePath: string;
	let tempHomeDir: string;
	let shimDir: string;
	let shimLogFile: string;
	let userDataDir: string;

	test.beforeAll(async () => {
		testRepo = createTestRepo();
		persistedStateDir = realpathSync(
			mkdtempSync(join(tmpdir(), "ofa-agent-install-cli-present-")),
		);
		persistedStatePath = join(persistedStateDir, "workspace-state.json");

		// Temp HOME
		tempHomeDir = realpathSync(
			mkdtempSync(join(tmpdir(), "ofa-agent-install-home-")),
		);

		// Isolate userData: without this the app falls back to the real OS
		// user-data dir (electron/main/index.ts only calls app.setPath("userData",
		// ...) when AI14ALL_USER_DATA_PATH is set), which shares the developer's
		// live review-mcp port config and collides with a running instance.
		userDataDir = realpathSync(
			mkdtempSync(join(tmpdir(), "ofa-agent-install-cli-present-ud-")),
		);

		// Shim log file — shims append their args here
		shimLogFile = join(tempHomeDir, "shim-calls.log");
		writeFileSync(shimLogFile, "", "utf-8");

		// Shim dir on PATH
		shimDir = realpathSync(
			mkdtempSync(join(tmpdir(), "ofa-agent-install-shims-")),
		);

		// ai-ezio registration is a direct mcp.json write (no CLI call), so its
		// shim only needs to exist for detection.
		writeProbeShims(shimDir, ["claude", "codex", "ai-ezio"], shimLogFile);

		// Launch app with custom HOME and PATH. XDG_CONFIG_HOME is pinned inside the
		// temp HOME so ezio's config root (`$XDG_CONFIG_HOME/ai-ezio`) is contained
		// and deterministic regardless of the runner's environment.
		// args: ["."] (package mode) so app.getAppPath() = repo root: agentInstall's
		// dev-mode resourcesPath is join(appPath, "assets"); script-mode
		// "out/main/index.js" yields appPath = out/main, where no assets exist.
		app = await electron.launch({
			args: ["."],
			env: {
				...process.env,
				AI14ALL_E2E: "1",
				AI14ALL_E2E_PICK_PATH: testRepo.repoPath,
				AI14ALL_WORKSPACE_STATE_PATH: persistedStatePath,
				HOME: tempHomeDir,
				XDG_CONFIG_HOME: join(tempHomeDir, ".config"),
				PATH: `${shimDir}:${process.env.PATH ?? ""}`,
				AI14ALL_USER_DATA_PATH: userDataDir,
			},
		});
		page = await app.firstWindow({ timeout: 60_000 });
		await page.waitForFunction(() => "ai14all" in window, null, {
			timeout: 30_000,
		});
		page.setDefaultTimeout(60_000);

		// Navigate into workspace
		await page.getByRole("button", { name: "Browse" }).click();
		await page.getByRole("button", { name: "Load" }).click();
		const worktreeNav = page.getByRole("navigation", {
			name: "Worktree sessions",
		});
		await expect(
			worktreeNav.getByRole("button", { name: /feature-a/i }),
		).toBeVisible({ timeout: 15_000 });
	}, 90_000);

	test.afterAll(async () => {
		try {
			await closeApp(app);
		} finally {
			rmSync(persistedStateDir, { recursive: true, force: true });
			rmSync(tempHomeDir, { recursive: true, force: true });
			rmSync(shimDir, { recursive: true, force: true });
			rmSync(userDataDir, { recursive: true, force: true });
			testRepo?.cleanup();
		}
	});

	test("install succeeds and SKILL.md is written", async () => {
		test.setTimeout(120_000);

		// Call install via window.ai14all.agentInstall
		const { results } = await page.evaluate(async () => {
			const ai = (window as unknown as { ai14all: typeof window.ai14all })
				.ai14all;
			return ai.agentInstall.install(["claude-code", "codex", "ezio"]);
		});

		// All three providers should report ok: true
		const claudeResult = results.find(
			(r: { id: string; ok: boolean }) => r.id === "claude-code",
		);
		const codexResult = results.find(
			(r: { id: string; ok: boolean }) => r.id === "codex",
		);
		const ezioResult = results.find(
			(r: { id: string; ok: boolean }) => r.id === "ezio",
		);
		expect(claudeResult?.ok).toBe(true);
		expect(codexResult?.ok).toBe(true);
		expect(ezioResult?.ok).toBe(true);

		// SKILL.md written for claude
		const claudeSkillPath = join(
			tempHomeDir,
			".claude",
			"skills",
			"phingoo-fix-review",
			"SKILL.md",
		);
		expect(existsSync(claudeSkillPath)).toBe(true);
		const claudeSkillContent = readFileSync(claudeSkillPath, "utf-8");
		expect(claudeSkillContent).toMatch(/^---\nname: phingoo-fix-review/);

		// SKILL.md written for codex
		const codexSkillPath = join(
			tempHomeDir,
			".codex",
			"skills",
			"phingoo-fix-review",
			"SKILL.md",
		);
		expect(existsSync(codexSkillPath)).toBe(true);
		const codexSkillContent = readFileSync(codexSkillPath, "utf-8");
		expect(codexSkillContent).toMatch(/^---\nname: phingoo-fix-review/);

		// Shim log: verify claude CLI was called with the expected MCP args
		const shimLog = readFileSync(shimLogFile, "utf-8");
		expect(shimLog).toMatch(
			/claude mcp add --transport http --scope user phingoo /,
		);

		// Shim log: verify codex CLI was called with --url
		expect(shimLog).toMatch(/codex mcp add --url .+ phingoo/);

		// ezio: registration is a direct file write into its config root, not a CLI
		// call. SKILL.md is written under `$XDG_CONFIG_HOME/ai-ezio/skills/...`.
		const ezioConfigDir = join(tempHomeDir, ".config", "ai-ezio");
		const ezioSkillPath = join(
			ezioConfigDir,
			"skills",
			"phingoo-fix-review",
			"SKILL.md",
		);
		expect(existsSync(ezioSkillPath)).toBe(true);
		expect(readFileSync(ezioSkillPath, "utf-8")).toMatch(
			/^---\nname: phingoo-fix-review/,
		);

		// ezio mcp.json gains the stdio->HTTP mcp-remote bridge entry pointing at
		// Phingoo's MCP URL, since ezio's host can't consume the HTTP URL directly.
		const ezioMcp = JSON.parse(
			readFileSync(join(ezioConfigDir, "mcp.json"), "utf-8"),
		);
		expect(ezioMcp.mcpServers["phingoo"].command).toBe("npx");
		expect(ezioMcp.mcpServers["phingoo"].args).toEqual([
			"-y",
			"mcp-remote",
			expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/),
		]);
	});
});

// ---------------------------------------------------------------------------
// Version-guard statuses — skipped-newer / up-to-date paths (spec §5.6)
// ---------------------------------------------------------------------------

test.describe.serial("AgentSkillInstaller — version-guard statuses", () => {
	let app: ElectronApplication | undefined;
	let page: Page;
	let testRepo: TestRepo;
	let persistedStateDir: string;
	let persistedStatePath: string;
	let tempHomeDir: string;
	let shimDir: string;
	let userDataDir: string;

	const SKILL_IDS = ["phingoo-fix-review", "phingoo-session-status"] as const;

	function installedSkillPath(id: string): string {
		return join(tempHomeDir, ".claude", "skills", id, "SKILL.md");
	}

	// Dev-mode resourcesPath is `<appPath>/assets`, so the repo's own assets
	// are the bundled skills the app serves in this test.
	function bundledSkillContent(id: string): string {
		return readFileSync(
			join("assets", "agent-skills", id, "SKILL.md"),
			"utf-8",
		);
	}

	function seedInstalled(id: string, content: string): void {
		mkdirSync(join(tempHomeDir, ".claude", "skills", id), { recursive: true });
		writeFileSync(installedSkillPath(id), content, "utf-8");
	}

	test.beforeAll(async () => {
		testRepo = createTestRepo();
		persistedStateDir = realpathSync(
			mkdtempSync(join(tmpdir(), "ofa-agent-install-guard-")),
		);
		persistedStatePath = join(persistedStateDir, "workspace-state.json");
		tempHomeDir = realpathSync(
			mkdtempSync(join(tmpdir(), "ofa-agent-install-guard-home-")),
		);
		shimDir = realpathSync(
			mkdtempSync(join(tmpdir(), "ofa-agent-install-guard-shims-")),
		);
		userDataDir = realpathSync(
			mkdtempSync(join(tmpdir(), "ofa-agent-install-guard-ud-")),
		);
		writeProbeShims(shimDir, ["claude"], null);

		// args: ["."] (package mode) so app.getAppPath() = repo root: agentInstall's
		// dev-mode resourcesPath is join(appPath, "assets"); script-mode
		// "out/main/index.js" yields appPath = out/main, where no assets exist.
		app = await electron.launch({
			args: ["."],
			env: {
				...process.env,
				AI14ALL_E2E: "1",
				AI14ALL_E2E_PICK_PATH: testRepo.repoPath,
				AI14ALL_WORKSPACE_STATE_PATH: persistedStatePath,
				HOME: tempHomeDir,
				XDG_CONFIG_HOME: join(tempHomeDir, ".config"),
				PATH: `${shimDir}:${process.env.PATH ?? ""}`,
				AI14ALL_USER_DATA_PATH: userDataDir,
			},
		});
		page = await app.firstWindow({ timeout: 60_000 });
		await page.waitForFunction(() => "ai14all" in window, null, {
			timeout: 30_000,
		});
		page.setDefaultTimeout(60_000);

		await page.getByRole("button", { name: "Browse" }).click();
		await page.getByRole("button", { name: "Load" }).click();
		const worktreeNav = page.getByRole("navigation", {
			name: "Worktree sessions",
		});
		await expect(
			worktreeNav.getByRole("button", { name: /feature-a/i }),
		).toBeVisible({ timeout: 15_000 });
	}, 90_000);

	test.afterAll(async () => {
		try {
			await closeApp(app);
		} finally {
			rmSync(persistedStateDir, { recursive: true, force: true });
			rmSync(tempHomeDir, { recursive: true, force: true });
			rmSync(shimDir, { recursive: true, force: true });
			rmSync(userDataDir, { recursive: true, force: true });
			testRepo?.cleanup();
		}
	});

	test("skips a newer installed version and leaves it byte-untouched", async () => {
		test.setTimeout(120_000);
		const newerContent =
			"---\nname: guard-test\nversion: 9.9.9\n---\n\nlocally newer body\n";
		for (const id of SKILL_IDS) seedInstalled(id, newerContent);

		const { results } = await page.evaluate(async () => {
			const ai = (window as unknown as { ai14all: typeof window.ai14all })
				.ai14all;
			return ai.agentInstall.install(["claude-code"]);
		});
		const claude = results.find(
			(r: { id: string }) => r.id === "claude-code",
		) as { ok: boolean; message: string | null };
		expect(claude.ok).toBe(true);
		expect(claude.message).toMatch(/skipped — newer version installed/);
		for (const id of SKILL_IDS) {
			expect(readFileSync(installedSkillPath(id), "utf-8")).toBe(newerContent);
		}
	});

	test("reports Already up to date on equal versions with zero writes", async () => {
		test.setTimeout(120_000);
		for (const id of SKILL_IDS) seedInstalled(id, bundledSkillContent(id));
		const mtimesBefore = SKILL_IDS.map(
			(id) => statSync(installedSkillPath(id)).mtimeMs,
		);

		const { results } = await page.evaluate(async () => {
			const ai = (window as unknown as { ai14all: typeof window.ai14all })
				.ai14all;
			return ai.agentInstall.install(["claude-code"]);
		});
		const claude = results.find(
			(r: { id: string }) => r.id === "claude-code",
		) as { ok: boolean; message: string | null };
		expect(claude.ok).toBe(true);
		expect(claude.message).toBe("Already up to date");
		SKILL_IDS.forEach((id, i) => {
			expect(readFileSync(installedSkillPath(id), "utf-8")).toBe(
				bundledSkillContent(id),
			);
			// Zero writes: mtime unchanged, not merely identical bytes.
			expect(statSync(installedSkillPath(id)).mtimeMs).toBe(mtimesBefore[i]);
		});
	});

	test("install modal shows the up-to-date status instead of Installed", async () => {
		test.setTimeout(120_000);
		// Installed copies still equal the bundled versions from the previous test.
		await app!.evaluate(({ BrowserWindow }) => {
			BrowserWindow.getAllWindows()[0]?.webContents.send(
				"review:openInstallModal",
			);
		});
		const dialog = page.getByRole("dialog");
		await expect(
			dialog.getByText("Connect your coding agents to Phingoo"),
		).toBeVisible();
		await dialog.getByRole("checkbox").first().check();
		await dialog.getByRole("button", { name: "Install" }).click();
		await expect(dialog.getByText("Already up to date")).toBeVisible();
		// Gap rows (Codex, ezio) are preselected and install too; only the
		// already-installed Claude row must show the status, not Installed.
		const claudeRow = dialog
			.getByRole("listitem")
			.filter({ hasText: "Claude Code" });
		await expect(claudeRow.getByText(/^Installed/)).not.toBeVisible();
	});
});

// ---------------------------------------------------------------------------
// Test 2: CLI-absent — checkboxes disabled, nothing written
// ---------------------------------------------------------------------------

test.describe.serial("AgentSkillInstaller — CLI-absent path", () => {
	let app: ElectronApplication | undefined;
	let page: Page;
	let testRepo: TestRepo;
	let persistedStateDir: string;
	let persistedStatePath: string;
	let tempHomeDir: string;
	/** PATH that contains neither claude nor codex */
	let strippedPath: string;
	/** Original content seeded into ~/.claude.json */
	let seededClaudeJson: string;
	let userDataDir: string;

	test.beforeAll(async () => {
		testRepo = createTestRepo();
		persistedStateDir = realpathSync(
			mkdtempSync(join(tmpdir(), "ofa-agent-install-cli-absent-")),
		);
		persistedStatePath = join(persistedStateDir, "workspace-state.json");

		// Temp HOME — seed config roots without CLI
		tempHomeDir = realpathSync(
			mkdtempSync(join(tmpdir(), "ofa-agent-install-home2-")),
		);

		// Isolate userData: without this the app falls back to the real OS
		// user-data dir (electron/main/index.ts only calls app.setPath("userData",
		// ...) when AI14ALL_USER_DATA_PATH is set), which shares the developer's
		// live review-mcp port config and collides with a running instance.
		userDataDir = realpathSync(
			mkdtempSync(join(tmpdir(), "ofa-agent-install-cli-absent-ud-")),
		);

		// ~/.claude.json — configRootDetected for ClaudeProvider
		seededClaudeJson = JSON.stringify({ oauth: { token: "secret" } });
		writeFileSync(join(tempHomeDir, ".claude.json"), seededClaudeJson, "utf-8");

		// ~/.codex/ — configRootDetected for CodexProvider
		mkdirSync(join(tempHomeDir, ".codex"), { recursive: true });

		// $XDG_CONFIG_HOME/ai-ezio/ — configRootDetected for EzioProvider
		mkdirSync(join(tempHomeDir, ".config", "ai-ezio"), { recursive: true });

		// Strip claude + codex + ezio from PATH. Matching on the directory path
		// string alone is not enough: shared bin dirs (e.g. /opt/homebrew/bin)
		// contain the real binaries without "claude"/"codex"/"ezio" in their
		// path, so also drop any dir that actually contains one of the CLIs.
		strippedPath = (process.env.PATH ?? "")
			.split(":")
			.filter(
				(p) =>
					!p.includes("claude") &&
					!p.includes("codex") &&
					!p.includes("ezio") &&
					!existsSync(join(p, "claude")) &&
					!existsSync(join(p, "codex")) &&
					!existsSync(join(p, "ai-ezio")),
			)
			.join(":");

		// Launch app.
		// args: ["."] (package mode) so app.getAppPath() = repo root: agentInstall's
		// dev-mode resourcesPath is join(appPath, "assets"); script-mode
		// "out/main/index.js" yields appPath = out/main, where no assets exist.
		app = await electron.launch({
			args: ["."],
			env: {
				...process.env,
				AI14ALL_E2E: "1",
				AI14ALL_E2E_PICK_PATH: testRepo.repoPath,
				AI14ALL_WORKSPACE_STATE_PATH: persistedStatePath,
				HOME: tempHomeDir,
				XDG_CONFIG_HOME: join(tempHomeDir, ".config"),
				PATH: strippedPath,
				AI14ALL_USER_DATA_PATH: userDataDir,
			},
		});
		page = await app.firstWindow({ timeout: 60_000 });
		await page.waitForFunction(() => "ai14all" in window, null, {
			timeout: 30_000,
		});
		page.setDefaultTimeout(60_000);

		// Navigate into workspace
		await page.getByRole("button", { name: "Browse" }).click();
		await page.getByRole("button", { name: "Load" }).click();
		const worktreeNav = page.getByRole("navigation", {
			name: "Worktree sessions",
		});
		await expect(
			worktreeNav.getByRole("button", { name: /feature-a/i }),
		).toBeVisible({ timeout: 15_000 });
	}, 90_000);

	test.afterAll(async () => {
		try {
			await closeApp(app);
		} finally {
			rmSync(persistedStateDir, { recursive: true, force: true });
			rmSync(tempHomeDir, { recursive: true, force: true });
			rmSync(userDataDir, { recursive: true, force: true });
			testRepo?.cleanup();
		}
	});

	test("listProviders reports CLI unavailable, configRoot detected", async () => {
		test.setTimeout(60_000);

		const { providers } = await page.evaluate(async () => {
			const ai = (window as unknown as { ai14all: typeof window.ai14all })
				.ai14all;
			return ai.agentInstall.listProviders();
		});

		const claude = providers.find(
			(p: { id: string }) => p.id === "claude-code",
		);
		const codex = providers.find((p: { id: string }) => p.id === "codex");
		const ezio = providers.find((p: { id: string }) => p.id === "ezio");

		// CLI not on PATH — all unavailable
		expect(claude?.cliAvailable).toBe(false);
		expect(codex?.cliAvailable).toBe(false);
		expect(ezio?.cliAvailable).toBe(false);

		// Config roots exist via seeded files/dirs
		expect(claude?.configRootDetected).toBe(true);
		expect(codex?.configRootDetected).toBe(true);
		expect(ezio?.configRootDetected).toBe(true);
	});

	test("install fails with 'not available' and writes nothing", async () => {
		test.setTimeout(60_000);

		const { results } = await page.evaluate(async () => {
			const ai = (window as unknown as { ai14all: typeof window.ai14all })
				.ai14all;
			return ai.agentInstall.install(["claude-code"]);
		});

		// Install should fail — CLI not available
		const claudeResult = results.find(
			(r: { id: string; ok: boolean; message: string | null }) =>
				r.id === "claude-code",
		);
		expect(claudeResult?.ok).toBe(false);
		expect(claudeResult?.message).toMatch(/not available/i);

		// ~/.claude.json must be byte-identical to seeded content
		const actualClaudeJson = readFileSync(
			join(tempHomeDir, ".claude.json"),
			"utf-8",
		);
		expect(actualClaudeJson).toBe(seededClaudeJson);

		// ~/.codex/config.toml must NOT exist
		expect(existsSync(join(tempHomeDir, ".codex", "config.toml"))).toBe(false);
	});

	test.skip("installs claude-code via override path picked from file dialog", async () => {
		// Harness currently broken — see top-of-file skip reason.
		// When unblocked:
		// 1. Build a fixture binary: `#!/bin/sh\necho "$@" >> "$AI14ALL_TEST_LOG"\n`
		//    chmod +x, place under tmpdir.
		// 2. Stub dialog.showOpenDialog via ElectronApplication.evaluate:
		//    `dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })`
		// 3. Open install modal, click "Locate Claude Code CLI…", confirm row flips
		//    to "CLI detected (override: …)", check box, click Install.
		// 4. Assert AI14ALL_TEST_LOG contains "mcp add --transport http --scope user
		//    phingoo <url>".
	});

	test.skip("opens install modal from sidebar CTA when no provider is installed", async () => {
		// Harness currently broken — see top-of-file skip reason.
		// When unblocked:
		// 1. Launch app fresh (no SKILL.md persisted).
		// 2. Open a worktree with the review overlay.
		// 3. Assert data-testid="agent-install-cta" is visible in the comment sidebar.
		// 4. Click the CTA Install… button; assert install modal becomes visible.
	});
});

test.skip("AgentInstallModal closes on Escape", async () => {
	// Pending Playwright/Electron preload harness fix.
	// Intent: open install modal via menu, press Escape, assert modal not visible.
});

test.skip("AgentInstallModal closes on overlay click", async () => {
	// Pending harness fix.
	// Intent: open install modal, click .shell-app-dialog__overlay, assert modal not visible.
});

test.skip("AgentInstallModal restores focus on close", async () => {
	// Pending harness fix.
	// Intent: open via menu (focus on menu trigger), close via Escape, assert
	// trigger receives focus again.
});

test.skip("NewWorktreeDialog closes on Escape", async () => {
	// Pending harness fix.
	// Intent: open new-session dialog from sidebar, press Escape, assert dialog
	// not visible and underlying app remains interactive.
});

// ---------------------------------------------------------------------------
// Phingoo rename: legacy migration, failure persistence, dismissal
// ---------------------------------------------------------------------------

type Provider = "claude" | "codex" | "ezio";

const SHIM_FOR: Record<Provider, ShimName> = {
	claude: "claude",
	codex: "codex",
	ezio: "ai-ezio",
};
const PROVIDER_ID: Record<Provider, "claude-code" | "codex" | "ezio"> = {
	claude: "claude-code",
	codex: "codex",
	ezio: "ezio",
};
const LEGACY_IDS = ["ai-14all-fix-review", "ai-14all-session-status"] as const;
const PHINGOO_IDS = ["phingoo-fix-review", "phingoo-session-status"] as const;
const DISMISSED_KEY = "ai14all.dismissedInstallGap";

const LEGACY_ONE =
	"⚡ ai-14all is now Phingoo — reconnect Claude Code to update its review and status tools";
const LEGACY_MANY = "⚡ ai-14all is now Phingoo — reconnect 3 agents to update";
const FAILED_ONE = "⚡ Connecting Claude Code to Phingoo didn't finish — retry";

function bundledSkill(id: string): string {
	return readFileSync(join("assets", "agent-skills", id, "SKILL.md"), "utf-8");
}

type Env = {
	home: string;
	userData: string;
	shimDir: string;
	shimLog: string;
	stateDir: string;
	statePath: string;
	testRepo: TestRepo;
};

type Running = { app: ElectronApplication; page: Page };

function createEnv(providers: readonly Provider[]): Env {
	const home = realpathSync(mkdtempSync(join(tmpdir(), "ofa-agent-mig-home-")));
	const shimDir = realpathSync(
		mkdtempSync(join(tmpdir(), "ofa-agent-mig-shims-")),
	);
	const stateDir = realpathSync(
		mkdtempSync(join(tmpdir(), "ofa-agent-mig-state-")),
	);
	const shimLog = join(home, "shim-calls.log");
	writeFileSync(shimLog, "", "utf-8");
	writeProbeShims(
		shimDir,
		providers.map((p) => SHIM_FOR[p]),
		shimLog,
	);
	return {
		home,
		shimDir,
		shimLog,
		stateDir,
		statePath: join(stateDir, "workspace-state.json"),
		userData: realpathSync(mkdtempSync(join(tmpdir(), "ofa-agent-mig-ud-"))),
		testRepo: createTestRepo(),
	};
}

function disposeEnv(env: Env | undefined): void {
	if (!env) return;
	for (const dir of [env.home, env.shimDir, env.stateDir, env.userData]) {
		rmSync(dir, { recursive: true, force: true });
	}
	env.testRepo.cleanup();
}

/**
 * PATH holding only the shims: real claude/codex/ai-ezio on the host must not
 * be detected, or providers a test did not shim would add unrelated gaps.
 */
function shimOnlyPath(shimDir: string): string {
	const rest = (process.env.PATH ?? "")
		.split(":")
		.filter(
			(p) =>
				!existsSync(join(p, "claude")) &&
				!existsSync(join(p, "codex")) &&
				!existsSync(join(p, "ai-ezio")),
		);
	return [shimDir, ...rest].join(":");
}

async function openWorkspace(page: Page): Promise<void> {
	const nav = page.getByRole("navigation", { name: "Worktree sessions" });
	const browse = page.getByRole("button", { name: "Browse" });
	// A relaunch on persisted state asks whether to restore the workspace.
	const restore = page.getByRole("button", {
		name: "Restore previous workspace",
	});
	await Promise.race(
		[nav, browse, restore].map((l) => l.waitFor().catch(() => {})),
	);
	if (await restore.isVisible()) {
		await restore.click();
	} else if (!(await nav.isVisible())) {
		await browse.click();
		await page.getByRole("button", { name: "Load" }).click();
	}
	await expect(nav.getByRole("button", { name: /feature-a/i })).toBeVisible({
		timeout: 15_000,
	});
}

/**
 * Launch the app on `env`. args: ["."] (package mode) so app.getAppPath() is
 * the repo root and the bundled skills resolve under ./assets. `initScript`
 * runs before any page script (applied via a reload, since the first window
 * already exists once launch resolves).
 */
async function launchOn(env: Env, initScript?: string): Promise<Running> {
	const app = await electron.launch({
		args: ["."],
		env: {
			...process.env,
			AI14ALL_E2E: "1",
			AI14ALL_E2E_PICK_PATH: env.testRepo.repoPath,
			AI14ALL_WORKSPACE_STATE_PATH: env.statePath,
			HOME: env.home,
			XDG_CONFIG_HOME: join(env.home, ".config"),
			PATH: shimOnlyPath(env.shimDir),
			AI14ALL_USER_DATA_PATH: env.userData,
		},
	});
	const page = await app.firstWindow({ timeout: 60_000 });
	const ready = () =>
		page.waitForFunction(() => "ai14all" in window, null, { timeout: 30_000 });
	await ready();
	page.setDefaultTimeout(60_000);
	if (initScript) {
		await app.context().addInitScript(initScript);
		await page.reload();
		await ready();
	}
	await openWorkspace(page);
	return { app, page };
}

function skillsDir(env: Env, provider: Provider): string {
	switch (provider) {
		case "claude":
			return join(env.home, ".claude", "skills");
		case "codex":
			return join(env.home, ".codex", "skills");
		case "ezio":
			return join(env.home, ".config", "ai-ezio", "skills");
	}
}

function seedSkill(
	env: Env,
	provider: Provider,
	id: string,
	content = `---\nname: ${id}\nversion: 0.0.1\n---\n\nseeded\n`,
): string {
	const dir = join(skillsDir(env, provider), id);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "SKILL.md"), content, "utf-8");
	return dir;
}

const EZIO_LEGACY_MCP = {
	mcpServers: {
		"ai-14all": {
			command: "npx",
			args: ["-y", "mcp-remote", "http://127.0.0.1:1/mcp"],
		},
	},
	toolPolicy: { "ai-14all__list_pending_reviews": "allow" },
};

function ezioMcpPath(env: Env): string {
	return join(env.home, ".config", "ai-ezio", "mcp.json");
}

function seedEzioLegacyMcp(env: Env): void {
	mkdirSync(join(env.home, ".config", "ai-ezio"), { recursive: true });
	writeFileSync(ezioMcpPath(env), JSON.stringify(EZIO_LEGACY_MCP), "utf-8");
}

function banner(page: Page) {
	return page.getByTestId("incomplete-install-banner");
}

/** The footer Close button (first in DOM order); it is disabled while busy. */
async function closeInstallModal(page: Page): Promise<void> {
	await page
		.getByRole("dialog")
		.getByRole("button", { name: "Close", exact: true })
		.first()
		.click();
}

/** Open the install modal from the banner, tick every agent, press `label`. */
async function installAllFromBanner(
	page: Page,
	action: "Update…" | "Retry…",
	label: "Update" | "Retry",
): Promise<void> {
	await banner(page).getByRole("button", { name: action }).click();
	const dialog = page.getByRole("dialog");
	const boxes = dialog.getByRole("checkbox");
	for (const box of await boxes.all()) {
		if (await box.isEnabled()) await box.check();
	}
	await dialog.getByRole("button", { name: label, exact: true }).click();
	await closeInstallModal(page);
}

test.describe.serial("AgentSkillInstaller — legacy ai-14all migration", () => {
	let env: Env | undefined;
	let running: Running | undefined;

	test.afterEach(async () => {
		try {
			await closeApp(running?.app);
		} finally {
			running = undefined;
			disposeEnv(env);
			env = undefined;
		}
	});

	test("SKILL.md-only legacy dirs for all providers are replaced by Phingoo", async () => {
		test.setTimeout(180_000);
		env = createEnv(["claude", "codex", "ezio"]);
		const e = env;
		for (const p of ["claude", "codex", "ezio"] as const) {
			for (const id of LEGACY_IDS) seedSkill(e, p, id);
		}
		seedEzioLegacyMcp(e);

		running = await launchOn(e);
		const { page } = running;
		await expect(banner(page)).toContainText(LEGACY_MANY);

		await installAllFromBanner(page, "Update…", "Update");
		await expect(banner(page)).toBeHidden();

		for (const p of ["claude", "codex", "ezio"] as const) {
			for (const id of LEGACY_IDS) {
				expect(existsSync(join(skillsDir(e, p), id))).toBe(false);
			}
			for (const id of PHINGOO_IDS) {
				expect(existsSync(join(skillsDir(e, p), id, "SKILL.md"))).toBe(true);
			}
		}
		const mcp = JSON.parse(readFileSync(ezioMcpPath(e), "utf-8"));
		expect(mcp.mcpServers["ai-14all"]).toBeUndefined();
		expect(mcp.mcpServers.phingoo.command).toBe("npx");
		expect(mcp.toolPolicy).toEqual({ phingoo__list_pending_reviews: "allow" });
	});

	test("a user file inside a legacy dir survives; SKILL.md is removed", async () => {
		test.setTimeout(180_000);
		env = createEnv(["claude", "codex", "ezio"]);
		const e = env;
		for (const p of ["claude", "codex", "ezio"] as const) {
			for (const id of LEGACY_IDS) seedSkill(e, p, id);
		}
		seedEzioLegacyMcp(e);
		const evalsDir = join(skillsDir(e, "claude"), LEGACY_IDS[0], "evals");
		mkdirSync(evalsDir, { recursive: true });
		writeFileSync(join(evalsDir, "x.json"), "{}", "utf-8");

		running = await launchOn(e);
		const { page } = running;
		await expect(banner(page)).toContainText(LEGACY_MANY);

		await installAllFromBanner(page, "Update…", "Update");
		await expect(banner(page)).toBeHidden();

		expect(existsSync(join(evalsDir, "x.json"))).toBe(true);
		expect(
			existsSync(join(skillsDir(e, "claude"), LEGACY_IDS[0], "SKILL.md")),
		).toBe(false);
		expect(existsSync(join(skillsDir(e, "codex"), LEGACY_IDS[0]))).toBe(false);
		for (const id of PHINGOO_IDS) {
			expect(existsSync(join(skillsDir(e, "claude"), id, "SKILL.md"))).toBe(
				true,
			);
		}
	});

	test("both generations present: reconnect removes legacy and keeps Phingoo", async () => {
		test.setTimeout(180_000);
		env = createEnv(["claude"]);
		const e = env;
		for (const id of LEGACY_IDS) seedSkill(e, "claude", id);
		for (const id of PHINGOO_IDS) {
			seedSkill(e, "claude", id, bundledSkill(id));
		}

		running = await launchOn(e);
		const { page } = running;
		await expect(banner(page)).toContainText(LEGACY_ONE);

		await installAllFromBanner(page, "Update…", "Update");
		await expect(banner(page)).toBeHidden();

		for (const id of LEGACY_IDS) {
			expect(existsSync(join(skillsDir(e, "claude"), id))).toBe(false);
		}
		for (const id of PHINGOO_IDS) {
			expect(
				readFileSync(join(skillsDir(e, "claude"), id, "SKILL.md"), "utf-8"),
			).toBe(bundledSkill(id));
		}
	});

	test("Phingoo review skill with only a legacy session-status skill is completed", async () => {
		test.setTimeout(180_000);
		env = createEnv(["claude"]);
		const e = env;
		seedSkill(e, "claude", PHINGOO_IDS[0], bundledSkill(PHINGOO_IDS[0]));
		seedSkill(e, "claude", LEGACY_IDS[1]);

		running = await launchOn(e);
		const { page } = running;
		await expect(banner(page)).toContainText(LEGACY_ONE);

		await installAllFromBanner(page, "Update…", "Update");
		await expect(banner(page)).toBeHidden();

		expect(existsSync(join(skillsDir(e, "claude"), LEGACY_IDS[1]))).toBe(false);
		expect(
			existsSync(join(skillsDir(e, "claude"), PHINGOO_IDS[1], "SKILL.md")),
		).toBe(true);
	});

	test("a stored dismissal of an older gap does not hide the legacy banner", async () => {
		test.setTimeout(180_000);
		env = createEnv(["claude"]);
		const e = env;
		for (const id of LEGACY_IDS) seedSkill(e, "claude", id);

		running = await launchOn(
			e,
			`try { localStorage.setItem(${JSON.stringify(DISMISSED_KEY)}, "claude-code"); } catch {}`,
		);
		const stored = await running.page.evaluate(
			(key) => localStorage.getItem(key),
			DISMISSED_KEY,
		);
		expect(stored).toBe("claude-code");
		await expect(banner(running.page)).toContainText(LEGACY_ONE);
	});
});

test.describe.serial("AgentSkillInstaller — failure persistence", () => {
	let env: Env | undefined;
	let running: Running | undefined;
	let lockedDir: string | undefined;

	test.afterAll(async () => {
		try {
			await closeApp(running?.app);
		} finally {
			if (lockedDir && existsSync(lockedDir)) chmodSync(lockedDir, 0o755);
			disposeEnv(env);
		}
	});

	test("failed reconnect shows retry wording, survives relaunch, retry succeeds", async () => {
		test.skip(process.getuid?.() === 0, "chmod cannot block root");
		test.setTimeout(240_000);
		env = createEnv(["claude"]);
		const e = env;
		for (const id of LEGACY_IDS) seedSkill(e, "claude", id);
		for (const id of PHINGOO_IDS) {
			seedSkill(e, "claude", id, bundledSkill(id));
		}
		// Removing a legacy skill dir needs write access to its parent.
		lockedDir = skillsDir(e, "claude");
		chmodSync(lockedDir, 0o555);

		running = await launchOn(e);
		await expect(banner(running.page)).toContainText(LEGACY_ONE);

		// Reconnect fails: the legacy dir cannot be removed.
		await banner(running.page).getByRole("button", { name: "Update…" }).click();
		const dialog = running.page.getByRole("dialog");
		await dialog.getByRole("checkbox").first().check();
		await dialog.getByRole("button", { name: "Update", exact: true }).click();
		await expect(dialog.getByText(/^Failed:/)).toBeVisible();
		await closeInstallModal(running.page);
		await expect(banner(running.page)).toContainText(FAILED_ONE);
		expect(
			existsSync(join(e.userData, "ai-14all", "install-attempts.json")),
		).toBe(true);

		// Relaunch on the same HOME and userData: the failure is remembered.
		await closeApp(running.app);
		running = await launchOn(e);
		await expect(banner(running.page)).toContainText(FAILED_ONE);

		// Restore permissions and retry.
		chmodSync(lockedDir, 0o755);
		await banner(running.page).getByRole("button", { name: "Retry…" }).click();
		const retryDialog = running.page.getByRole("dialog");
		await retryDialog.getByRole("checkbox").first().check();
		await retryDialog
			.getByRole("button", { name: "Retry", exact: true })
			.click();
		await closeInstallModal(running.page);
		await expect(banner(running.page)).toBeHidden();
		for (const id of LEGACY_IDS) {
			expect(existsSync(join(skillsDir(e, "claude"), id))).toBe(false);
		}
	});
});

test.describe.serial("AgentSkillInstaller — fresh home", () => {
	let env: Env | undefined;
	let running: Running | undefined;

	test.afterAll(async () => {
		try {
			await closeApp(running?.app);
		} finally {
			disposeEnv(env);
		}
	});

	test("writes only Phingoo artefacts and probes before registering", async () => {
		test.setTimeout(180_000);
		env = createEnv(["claude", "codex", "ezio"]);
		const e = env;
		running = await launchOn(e);

		const { results } = await running.page.evaluate(async () => {
			const ai = (window as unknown as { ai14all: typeof window.ai14all })
				.ai14all;
			return ai.agentInstall.install(["claude-code", "codex", "ezio"]);
		});
		for (const p of ["claude", "codex", "ezio"] as const) {
			expect(results.find((r) => r.id === PROVIDER_ID[p])?.ok).toBe(true);
			for (const id of PHINGOO_IDS) {
				expect(existsSync(join(skillsDir(e, p), id, "SKILL.md"))).toBe(true);
			}
			for (const id of LEGACY_IDS) {
				expect(existsSync(join(skillsDir(e, p), id))).toBe(false);
			}
		}
		const mcp = JSON.parse(readFileSync(ezioMcpPath(e), "utf-8"));
		expect(Object.keys(mcp.mcpServers)).toEqual(["phingoo"]);

		const log = readFileSync(e.shimLog, "utf-8");
		const at = (needle: string | RegExp): number => {
			const match =
				typeof needle === "string"
					? log.indexOf(needle)
					: (needle.exec(log)?.index ?? -1);
			expect(match, `shim log lacks ${needle}`).toBeGreaterThanOrEqual(0);
			return match;
		};
		// claude confirms absence from ~/.claude.json, never via `mcp list`.
		expect(at("claude mcp get ai-14all")).toBeLessThan(
			at("claude mcp add --transport http --scope user phingoo "),
		);
		expect(at("codex mcp get ai-14all")).toBeLessThan(
			at("codex mcp list --json"),
		);
		expect(at("codex mcp list --json")).toBeLessThan(
			at(/codex mcp add --url \S+ phingoo/),
		);
		expect(log).not.toMatch(/mcp add .*ai-14all/);
	});
});
