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
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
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

test.beforeAll(async () => {
	testRepo = createTestRepo();
	stateDir = realpathSync(mkdtempSync(join(tmpdir(), "ofa-detector-")));
	userDataDir = realpathSync(mkdtempSync(join(tmpdir(), "ofa-detector-ud-")));

	app = await electron.launch({
		args: ["out/main/index.js"],
		env: {
			...process.env,
			PHINGOO_E2E: "1",
			PHINGOO_E2E_PICK_PATH: testRepo.repoPath,
			PHINGOO_WORKSPACE_STATE_PATH: join(stateDir, "workspace-state.json"),
			PHINGOO_USER_DATA_PATH: userDataDir,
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
});
