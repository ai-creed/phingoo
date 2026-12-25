/**
 * E2E for the attention detector (spec
 * docs/superpowers/specs/2026-12-25-attention-detector-design.md).
 *
 * A stand-in agent (`fixtures/fake-claude-tui.mjs`) draws the screens Claude
 * Code draws — permission dialog, spinner, idle prompt — in a real PTY. The
 * main-process detector reads the headless mirror of that PTY and pushes
 * verdicts to the renderer; the sidebar must follow:
 *
 *   permission dialog -> waiting  (row "actionRequired", context = the question)
 *   spinner           -> working  (row "active", and still active after the
 *                                  10 s output-recency window has passed)
 *   idle prompt       -> done     (row "ready")
 *
 * None of these can come from the legacy regex classifier: process rows never
 * show "ready" from it, its `active` decays by recency after 10 s, and its
 * waiting context is the last output line rather than the question asked.
 *
 * Key data-attributes (see session-attention.spec.ts):
 *   - Worktree nav button: `data-attention`
 *   - Process row indicator: `[data-testid="process-state-indicator"]`,
 *     `data-state` = "idle" | "active" | "actionRequired" | "ready" | "exited"
 */

import {
	test,
	expect,
	_electron as electron,
	type ElectronApplication,
	type Page,
} from "@playwright/test";
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { createTestRepo, type TestRepo } from "./fixtures/create-test-repo";
import { closeApp } from "./fixtures/close-app";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const FAKE_CLAUDE = join(FIXTURES, "fake-claude-tui.mjs");
// The node running Playwright, so the fixture never depends on the shell PATH.
const NODE = process.execPath;

let app: ElectronApplication | undefined;
let page: Page;
let testRepo: TestRepo;
let stateDir: string;
let userDataDir: string;
// Hook side: the spool the app tails and the home the hook installer edits
// are both throwaway directories, never the developer's own.
let attentionDir: string;
let fakeHome: string;
const CLAUDE_SETTINGS_BEFORE = `${JSON.stringify({ model: "opus" }, null, 2)}\n`;

test.beforeAll(async () => {
	testRepo = createTestRepo();
	stateDir = realpathSync(mkdtempSync(join(tmpdir(), "ofa-detector-")));
	userDataDir = realpathSync(mkdtempSync(join(tmpdir(), "ofa-detector-ud-")));
	attentionDir = realpathSync(mkdtempSync(join(tmpdir(), "ofa-detector-at-")));
	fakeHome = realpathSync(mkdtempSync(join(tmpdir(), "ofa-detector-home-")));
	mkdirSync(join(attentionDir, "spool"), { recursive: true });
	mkdirSync(join(fakeHome, ".claude"));
	writeFileSync(
		join(fakeHome, ".claude", "settings.json"),
		CLAUDE_SETTINGS_BEFORE,
	);

	app = await electron.launch({
		args: ["out/main/index.js"],
		env: {
			...process.env,
			PHINGOO_E2E: "1",
			PHINGOO_E2E_PICK_PATH: testRepo.repoPath,
			PHINGOO_WORKSPACE_STATE_PATH: join(stateDir, "workspace-state.json"),
			PHINGOO_USER_DATA_PATH: userDataDir,
			PHINGOO_ATTENTION_DIR: attentionDir,
			PHINGOO_E2E_ATTENTION_HOME: fakeHome,
		},
	});

	page = await app.firstWindow({ timeout: 60_000 });

	await page.getByRole("button", { name: "Browse" }).click();
	await expect(page.locator("#repo-path")).toHaveValue(testRepo.repoPath);
	await page.getByRole("button", { name: "Load" }).click();

	const nav = page.getByRole("navigation", { name: "Worktree sessions" });
	await expect(nav.getByRole("button", { name: /main/i })).toBeVisible({
		timeout: 15_000,
	});
	await nav.getByRole("button", { name: /main/i }).click();

	await expect(
		page
			.locator(".shell-terminal-slot:not(.shell-terminal-slot--empty)")
			.first(),
	).toBeVisible({ timeout: 15_000 });
}, 90_000);

test.afterAll(async () => {
	try {
		await closeApp(app);
	} finally {
		rmSync(stateDir, { recursive: true, force: true });
		rmSync(userDataDir, { recursive: true, force: true });
		rmSync(attentionDir, { recursive: true, force: true });
		rmSync(fakeHome, { recursive: true, force: true });
		testRepo?.cleanup();
	}
});

async function getVisibleTerminalSessionId(): Promise<string | null> {
	return page.evaluate<string | null>(() => {
		const pane = document.querySelector<HTMLElement>(
			'.shell-terminal-pane[aria-hidden="false"]',
		);
		return pane?.dataset.terminalSessionId ?? null;
	});
}

async function sendInput(sessionId: string, data: string): Promise<void> {
	await page.evaluate(
		async ({ sid, payload }) => {
			await window.phingoo.terminals.sendInput(sid, payload);
		},
		{ sid: sessionId, payload: data },
	);
}

function worktreeCard(name: RegExp) {
	return page
		.locator(".shell-sidebar__row")
		.filter({ has: page.getByRole("button", { name }) });
}

/** Append one event the way an installed agent hook does (hook-command.ts). */
function spoolHook(
	cli: string,
	event: string,
	payload: Record<string, unknown>,
	terminalSessionId = "",
): void {
	appendFileSync(
		join(attentionDir, "spool", `${cli}.jsonl`),
		`${JSON.stringify({
			ts: Math.floor(Date.now() / 1000),
			cli,
			event,
			tsid: terminalSessionId,
			payload: { hook_event_name: event, ...payload },
		})}\n`,
	);
}

type ShownNotification = {
	terminalSessionId: string | null;
	state: string;
	title: string;
	body: string;
};

async function shownNotifications(): Promise<ShownNotification[]> {
	return app!.evaluate(() => {
		const hooks = (
			globalThis as {
				__PHINGOO_E2E_HOOKS__?: { attentionNotifications?: unknown[] };
			}
		).__PHINGOO_E2E_HOOKS__;
		return (hooks?.attentionNotifications ?? []) as never;
	});
}

test.describe.serial("attention detector", () => {
	test.describe.configure({ timeout: 90_000 });

	let terminalSessionId: string;

	test("a Claude Code permission dialog shows as waiting, then working, then ready", async () => {
		const nav = page.getByRole("navigation", { name: "Worktree sessions" });
		const mainButton = nav.getByRole("button", { name: /main/i });
		const card = worktreeCard(/main/i);
		const indicator = card
			.locator('[data-testid="process-state-indicator"]')
			.first();
		const context = card.locator(".shell-sidebar__process-context").first();

		const sid = await getVisibleTerminalSessionId();
		if (!sid) {
			test.skip(true, "No visible terminal session");
			return;
		}
		terminalSessionId = sid;

		// Launch the stand-in agent. It sets the terminal title to "claude"
		// (-> the process is detected as an agent, the provider badge appears)
		// and draws the permission dialog. Sent ONCE: a re-send would reach the
		// running fixture as Enter and advance its screen.
		await sendInput(sid, `'${NODE}' '${FAKE_CLAUDE}'\n`);
		await expect(
			card.locator('.shell-sidebar__provider-badge[data-provider="claude"]'),
		).toBeVisible({ timeout: 20_000 });

		// 1. Permission dialog -> waiting, with the question as the context.
		await expect(indicator).toHaveAttribute("data-state", "actionRequired", {
			timeout: 15_000,
		});
		await expect(context).toHaveText("waiting: Do you want to proceed?", {
			timeout: 10_000,
		});
		await expect(mainButton).toHaveAttribute(
			"data-attention",
			"actionRequired",
		);

		// Looking at the session does not answer the prompt: re-selecting the
		// worktree (which clears acknowledgeable attention) leaves it waiting.
		await mainButton.click();
		await expect(indicator).toHaveAttribute("data-state", "actionRequired");

		// 2. "Answer" the prompt: the spinner returns -> working.
		await sendInput(sid, "\r");
		await expect(indicator).toHaveAttribute("data-state", "active", {
			timeout: 10_000,
		});
		// The fixture is silent now. Output recency alone would decay the row
		// to idle after 10 s; the detector still sees the spinner.
		await page.waitForTimeout(11_000);
		await expect(indicator).toHaveAttribute("data-state", "active");
		await expect(mainButton).toHaveAttribute("data-attention", "activity");

		// 3. The turn ends: idle input prompt -> done -> "ready".
		await sendInput(sid, "\r");
		await expect(indicator).toHaveAttribute("data-state", "ready", {
			timeout: 10_000,
		});
		await expect(context).toHaveText("ready: turn finished");
		await expect(mainButton).toHaveAttribute("data-attention", "ready");

		// Notifications: at most one, for the entry into waiting, carrying the
		// agent, the branch and the question. (Zero when the test window had
		// focus — the session was on screen, which is the documented exception.)
		const shown = await shownNotifications();
		expect(shown.length).toBeLessThanOrEqual(1);
		for (const n of shown) {
			expect(n.state).toBe("waiting");
			expect(n.terminalSessionId).toBe(sid);
			expect(n.title).toMatch(/^Claude Code needs you — /);
			expect(n.body).toBe("Do you want to proceed?");
		}
	});

	test("switching attention.detector to legacy withdraws the detector's verdict", async () => {
		test.skip(!terminalSessionId, "previous test did not start the agent");
		const card = worktreeCard(/main/i);
		const indicator = card
			.locator('[data-testid="process-state-indicator"]')
			.first();
		await expect(indicator).toHaveAttribute("data-state", "ready");

		const merged = await page.evaluate(async () =>
			window.phingoo.settings.write({ attention: { detector: "legacy" } }),
		);
		expect(merged.attention.detector).toBe("legacy");
		// The detector reason is gone: the row falls back to output recency
		// (never "ready" at process level), and the fixture is silent, so it
		// decays to idle once the 10 s activity window has passed.
		await expect(indicator).not.toHaveAttribute("data-state", "ready", {
			timeout: 10_000,
		});
		await expect(indicator).toHaveAttribute("data-state", "idle", {
			timeout: 20_000,
		});

		// Back on: the detector re-reads the screen. An idle prompt with no turn
		// observed since it was switched on is "at the prompt", not "ready".
		await page.evaluate(async () =>
			window.phingoo.settings.write({ attention: { detector: "screen" } }),
		);
		await page.waitForTimeout(2_000);
		await expect(indicator).toHaveAttribute("data-state", "idle");
	});

	test("an agent outside the app shows on the worktree it runs in", async () => {
		test.skip(!terminalSessionId, "first test did not start the agent");
		const nav = page.getByRole("navigation", { name: "Worktree sessions" });
		const mainButton = nav.getByRole("button", { name: /main/i });
		const card = worktreeCard(/main/i);
		const sessionContext = card.getByTestId("sidebar-session-context");
		await expect(mainButton).not.toHaveAttribute(
			"data-attention",
			"actionRequired",
		);
		const before = (await shownNotifications()).length;

		// Codex in some other terminal, in a subdirectory of this worktree,
		// asks for permission. Its hook carries no Phingoo terminal id, and the
		// only agent terminal here runs Claude Code, so it is an external agent.
		const external = {
			session_id: "e2e-external-codex",
			cwd: join(testRepo.repoPath, "src"),
		};
		spoolHook("codex", "PermissionRequest", {
			...external,
			tool_name: "shell",
		});
		await expect(mainButton).toHaveAttribute(
			"data-attention",
			"actionRequired",
			{ timeout: 10_000 },
		);
		await expect(sessionContext).toHaveText(
			"waiting: external Codex: Permission needed: shell",
		);
		// The Claude Code terminal's own row is not touched by it.
		await expect(
			card.locator('[data-testid="process-state-indicator"]').first(),
		).not.toHaveAttribute("data-state", "actionRequired");
		// Notified like any agent; no terminal in the app belongs to it.
		const shown = (await shownNotifications()).slice(before);
		expect(shown).toHaveLength(1);
		expect(shown[0]).toMatchObject({
			terminalSessionId: null,
			state: "waiting",
			body: "Permission needed: shell",
		});
		expect(shown[0].title).toMatch(/^Codex needs you — /);

		// Looking at the worktree does not answer that agent's prompt.
		await mainButton.click();
		await expect(mainButton).toHaveAttribute(
			"data-attention",
			"actionRequired",
		);

		// Answered there: it works on, then its session ends.
		spoolHook("codex", "PostToolUse", { ...external, tool_name: "shell" });
		await expect(mainButton).not.toHaveAttribute(
			"data-attention",
			"actionRequired",
			{ timeout: 10_000 },
		);
		await expect(sessionContext).toHaveText("active: external Codex: shell");
		spoolHook("codex", "SessionEnd", external);
		await expect(sessionContext).toHaveCount(0, { timeout: 10_000 });
	});

	test("a hook from inside an app terminal lands on that terminal's row", async () => {
		test.skip(!terminalSessionId, "first test did not start the agent");
		const card = worktreeCard(/main/i);
		const indicator = card
			.locator('[data-testid="process-state-indicator"]')
			.first();
		const context = card.locator(".shell-sidebar__process-context").first();
		// The stand-in still shows the idle prompt; its "hook" says it now
		// waits on a permission (newest evidence wins).
		spoolHook(
			"claude",
			"PermissionRequest",
			{ session_id: "e2e-in-app", cwd: testRepo.repoPath, tool_name: "Bash" },
			terminalSessionId,
		);
		await expect(indicator).toHaveAttribute("data-state", "actionRequired", {
			timeout: 10_000,
		});
		await expect(context).toHaveText("waiting: Permission needed: Bash");
		await expect(card.getByTestId("sidebar-session-context")).toHaveCount(0);
	});

	test("when the agent quits to the shell prompt, its last verdict is withdrawn", async () => {
		test.skip(!terminalSessionId, "first test did not start the agent");
		const card = worktreeCard(/main/i);
		const indicator = card
			.locator('[data-testid="process-state-indicator"]')
			.first();
		await expect(indicator).toHaveAttribute("data-state", "actionRequired");
		// Ctrl-C: the stand-in exits and the login shell's prompt returns; the
		// user clears the terminal. The process is still listed as an agent and
		// the pty is alive — before the "agent left" rule, "needs you" stood
		// here for ever, because a screen the adapter does not recognize never
		// displaced the last verdict.
		await sendInput(terminalSessionId, "\x03");
		await page.waitForTimeout(300);
		await sendInput(terminalSessionId, "clear\r");
		// Withdrawn after 10 s of nothing recognized: the row falls back to
		// output recency and, the shell being silent, ends up idle. (A verdict
		// that merely changed to "done" would show "ready" and stay there.)
		await expect(indicator).toHaveAttribute("data-state", "idle", {
			timeout: 30_000,
		});
	});

	test("the Settings dialog exposes the Attention group", async () => {
		await page.getByRole("button", { name: "Settings", exact: true }).click();
		const section = page.getByTestId("settings-attention");
		await expect(section).toBeVisible({ timeout: 10_000 });
		await expect(section.getByLabel("Agent state detector")).toHaveValue(
			"screen",
		);
		await expect(
			section.getByRole("checkbox", { name: "notify when an agent needs you" }),
		).toBeChecked();
	});

	test("agent hooks are installed only on request, with a preview, and removed exactly", async () => {
		const settingsFile = join(fakeHome, ".claude", "settings.json");
		const section = page.getByTestId("settings-attention");
		const row = section.getByTestId("settings-attention-hooks-claude");
		const result = section.getByTestId("settings-attention-hooks-result");
		// Only the CLI that is set up in this (throwaway) home is listed, and
		// opening Settings installed nothing.
		await expect(row).toContainText("Claude Code");
		await expect(row).toContainText("not installed");
		await expect(
			section.getByTestId("settings-attention-hooks-codex"),
		).toHaveCount(0);
		expect(readFileSync(settingsFile, "utf8")).toBe(CLAUDE_SETTINGS_BEFORE);

		// Preview: the dry-run diff, nothing written.
		await row.getByRole("button", { name: /Preview changes/ }).click();
		await expect(result).toContainText(
			"Installing hooks for Claude Code would change:",
		);
		await expect(result).toContainText("phingoo-attention-hook");
		expect(readFileSync(settingsFile, "utf8")).toBe(CLAUDE_SETTINGS_BEFORE);
		expect(existsSync(join(attentionDir, "hook-installer"))).toBe(false);

		// Install.
		await row.getByRole("button", { name: /^Install hooks/ }).click();
		await expect(row).toContainText("installed");
		await expect(row).not.toContainText("not installed");
		await expect(result).toContainText("Claude Code: hooks installed.");
		const installed = readFileSync(settingsFile, "utf8");
		expect(installed).toContain("phingoo-attention-hook");
		expect(JSON.parse(installed).model).toBe("opus");

		// Remove: byte-for-byte what was there before.
		await row.getByRole("button", { name: /^Remove hooks/ }).click();
		await expect(row).toContainText("not installed");
		expect(readFileSync(settingsFile, "utf8")).toBe(CLAUDE_SETTINGS_BEFORE);
	});
});
