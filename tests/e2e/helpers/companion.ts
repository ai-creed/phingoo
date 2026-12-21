import {
	expect,
	_electron as electron,
	type ElectronApplication,
	type Page,
} from "@playwright/test";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { closeApp } from "../fixtures/close-app";

export type Theme = "dark" | "light" | "warm" | "tui";
export const THEMES: Theme[] = ["dark", "light", "warm", "tui"];

type CompanionWindow = Window & {
	__phingooPtyResizeCounts?: Record<string, number>;
	__phingooTerminalRegistry?: { logicalLines(id: string): string[] };
};

export const MOD = process.platform === "darwin" ? "Meta" : "Control";

/** Per-session count of PTY resize IPC calls since the app started. */
export function resizeCounts(page: Page): Promise<Record<string, number>> {
	return page.evaluate(() => ({
		...((window as unknown as CompanionWindow).__phingooPtyResizeCounts ?? {}),
	}));
}

/** The terminal's buffer rows with soft-wrapped rows joined. */
export function logicalLines(page: Page, sessionId: string): Promise<string[]> {
	return page.evaluate(
		(id) =>
			(
				window as unknown as CompanionWindow
			).__phingooTerminalRegistry!.logicalLines(id),
		sessionId,
	);
}

/** The session id of the single terminal pane that is shown (aria-hidden="false"). */
export async function visibleTerminalSessionId(page: Page): Promise<string> {
	const pane = page.locator('.shell-terminal-pane[aria-hidden="false"]');
	await expect(pane).toHaveCount(1);
	return (await pane.getAttribute("data-terminal-session-id"))!;
}

export async function setTheme(page: Page, theme: Theme): Promise<void> {
	await page.evaluate(
		(value) =>
			(
				window as never as {
					phingoo: { settings: { write(p: unknown): Promise<unknown> } };
				}
			).phingoo.settings.write({ theme: value }),
		theme,
	);
	await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
}

type PersistedSession = {
	worktreeId: string;
	reviewMode: string;
	viewerOpen: boolean;
	viewerFull: boolean;
	selectedFilePath: string | null;
	selectedChangedFilePath: string | null;
	terminalLayoutId?: string;
	slotProcessIds?: Array<string | null>;
};

/** The worktree's session as last written to the persisted workspace state, or null. */
export function persistedSession(
	userDataDir: string,
	worktreeId: string,
): PersistedSession | null {
	try {
		const state = JSON.parse(
			readFileSync(join(userDataDir, "workspace-state.json"), "utf8"),
		) as {
			workspaces?: Array<{
				snapshot: { worktreeSessions: PersistedSession[] };
			}>;
		};
		for (const workspace of state.workspaces ?? []) {
			const found = workspace.snapshot.worktreeSessions.find(
				(s) => s.worktreeId === worktreeId,
			);
			if (found) return found;
		}
	} catch {
		// The file is written asynchronously; a missing or half-written file reads as "not yet".
	}
	return null;
}

export function persistedSplitRatio(userDataDir: string): number | null {
	try {
		const settings = JSON.parse(
			readFileSync(join(userDataDir, "settings.json"), "utf8"),
		) as { companionViewer?: { splitRatio?: number } };
		return settings.companionViewer?.splitRatio ?? null;
	} catch {
		return null;
	}
}

// Selectors that later tasks may need to retarget live here, in one place.
export const sel = {
	workArea: ".shell-work-area",
	terminalArea: ".shell-work-area__terminals",
	viewer: '[data-testid="review-expanded-portal"]',
	viewerHeader: ".shell-review-expanded-portal__header",
	viewerBody: ".shell-review-expanded-portal__body",
	dim: ".shell-terminal-dim",
	divider: '[data-testid="companion-divider"]',
	tab: '[data-testid="companion-tab"]',
	visiblePane: '.shell-terminal-pane[aria-hidden="false"]',
} as const;

export const viewerLocator = (page: Page) => page.locator(sel.viewer);
export const workAreaLocator = (page: Page) => page.locator(sel.workArea);
export const fullToggle = (page: Page) =>
	viewerLocator(page).getByRole("button", { name: /full/i });
export const closeButton = (page: Page) =>
	viewerLocator(page).getByRole("button", { name: "Close viewer" });

export type Box = { x: number; y: number; width: number; height: number };

export async function boxOf(page: Page, selector: string): Promise<Box> {
	const box = await page.locator(selector).first().boundingBox();
	expect(box, `${selector} has a box`).not.toBeNull();
	return box!;
}

export async function viewerRatio(page: Page): Promise<number> {
	const viewer = await boxOf(page, sel.viewer);
	const area = await boxOf(page, sel.workArea);
	return viewer.width / area.width;
}

export const presentation = (page: Page) =>
	workAreaLocator(page).getAttribute("data-presentation");

export async function expectPresentation(
	page: Page,
	expected: "closed" | "split" | "full" | "forced-full",
): Promise<void> {
	await expect(workAreaLocator(page)).toHaveAttribute(
		"data-presentation",
		expected,
	);
}

export async function openViewer(page: Page): Promise<void> {
	await page.keyboard.press(`${MOD}+j`);
	await expect(viewerLocator(page)).toBeVisible();
}

export async function ensureViewerClosed(page: Page): Promise<void> {
	if (
		!(await viewerLocator(page)
			.isVisible()
			.catch(() => false))
	)
		return;
	await page.keyboard.press(`${MOD}+j`);
	if (
		await viewerLocator(page)
			.isVisible()
			.catch(() => false)
	) {
		await closeButton(page).click();
	}
	await expect(viewerLocator(page)).toHaveCount(0);
}

/** Resizes the window until the terminal work area is `target` px wide. */
export async function setWorkAreaWidth(
	app: ElectronApplication,
	page: Page,
	target: number,
): Promise<void> {
	// Falls back to the terminal layer on a build that has no work-area wrapper yet.
	const area = page.locator(`${sel.workArea}, .shell-terminal-layer`).first();
	for (let attempt = 0; attempt < 5; attempt++) {
		const width = await area.evaluate((el) => el.getBoundingClientRect().width);
		if (Math.abs(width - target) <= 1) return;
		await app.evaluate(
			({ BrowserWindow }, delta) => {
				const win = BrowserWindow.getAllWindows()[0]!;
				const [w, h] = win.getSize();
				win.setSize(w! + delta, h!);
			},
			Math.round(target - width),
		);
		await page.waitForTimeout(300);
	}
	const width = await area.evaluate((el) => el.getBoundingClientRect().width);
	expect(Math.abs(width - target)).toBeLessThanOrEqual(1);
}

export const WIDE_WORK_AREA = 1200;
export const NARROW_WORK_AREA = 700;

export type LaunchedApp = { app: ElectronApplication; page: Page };

export async function launchCompanionApp(opts: {
	repoPath: string;
	userDataDir: string;
}): Promise<LaunchedApp> {
	// An empty ZDOTDIR makes zsh load no rc files. A developer's powerline-style
	// prompt redraws on every SIGWINCH and can blank cells of the wrapped line
	// above it, which fails the logical-line equality checks (AC6) intermittently.
	// It lives under userDataDir, which the test removes in afterAll.
	const zdotdir = join(opts.userDataDir, ".zdotdir");
	mkdirSync(zdotdir, { recursive: true });
	const app = await electron.launch({
		args: ["out/main/index.js"],
		env: {
			...process.env,
			ZDOTDIR: zdotdir,
			PHINGOO_E2E: "1",
			PHINGOO_E2E_PICK_PATH: opts.repoPath,
			PHINGOO_USER_DATA_PATH: opts.userDataDir,
		},
	});
	const page = await app.firstWindow({ timeout: 60_000 });
	return { app, page };
}

export async function restartCompanionApp(
	launched: LaunchedApp,
	opts: { repoPath: string; userDataDir: string },
): Promise<LaunchedApp> {
	await closeApp(launched.app);
	const next = await launchCompanionApp(opts);
	await expect(next.page.getByTestId("shell-layout")).toBeVisible({
		timeout: 30_000,
	});
	await setWorkAreaWidth(next.app, next.page, WIDE_WORK_AREA);
	return next;
}

export const sessionNav = (page: Page) =>
	page.getByRole("navigation", { name: "Worktree sessions" });
export const mainSessionButton = (page: Page) =>
	sessionNav(page).getByRole("button", { name: / main$/i });
export const featureSessionButton = (page: Page) =>
	sessionNav(page).getByRole("button", { name: /feature-a/i });

export async function selectSession(
	page: Page,
	button: ReturnType<typeof mainSessionButton>,
): Promise<void> {
	await button.click();
	await expect(button).toHaveAttribute("data-selected", "true", {
		timeout: 10_000,
	});
}

const activePanel = (page: Page) => page.locator('[data-active="true"]');

/** Chooses a layout with the viewer closed and starts a shell in every empty slot. */
export async function useLayout(
	page: Page,
	layoutId: "1" | "2-v" | "2-h",
	slotCount: number,
): Promise<void> {
	// A layout tile is disabled while more shells run than it has slots, so a
	// test that follows a two-slot test in the same app would wait on it forever.
	const badges = activePanel(page).locator('[data-testid^="slot-badge-"]');
	while ((await badges.count()) > slotCount) {
		const before = await badges.count();
		const index = (await badges.last().getAttribute("data-testid"))!.replace(
			"slot-badge-",
			"",
		);
		await activePanel(page).getByTestId(`slot-close-${index}`).click();
		const confirm = page.getByRole("button", { name: "Close", exact: true });
		if (await confirm.isVisible().catch(() => false)) await confirm.click();
		await expect(badges).toHaveCount(before - 1);
	}
	await page.getByRole("button", { name: "Choose layout" }).click();
	await page.getByTestId(`layout-tile-${layoutId}`).click();
	await expect(page.locator('[data-testid^="layout-tile-"]')).toHaveCount(0);
	for (let i = 0; i < slotCount; i++) {
		const cta = activePanel(page).getByTestId(`slot-cta-${i}`);
		if (await cta.isVisible().catch(() => false)) await cta.click();
		await expect(
			activePanel(page).getByTestId(`slot-badge-${i}`),
		).toHaveAttribute("data-status", "running", { timeout: 20_000 });
	}
}

/** Session ids of every terminal pane in the active panel, shown or not. */
export function allPaneSessionIds(page: Page): Promise<string[]> {
	return activePanel(page)
		.locator(".shell-terminal-pane")
		.evaluateAll((panes) =>
			panes.map((p) => p.getAttribute("data-terminal-session-id")!),
		);
}

/** Clicks into a slot's terminal so it becomes the active slot; viewer must be closed. */
export async function focusSlot(page: Page, index: number): Promise<string> {
	const slot = activePanel(page).getByTestId(`slot-${index}`);
	await slot.locator(".xterm").click();
	return (await slot
		.locator("[data-terminal-session-id]")
		.first()
		.getAttribute("data-terminal-session-id"))!;
}

export async function expectLine(
	page: Page,
	sessionId: string,
	line: string,
): Promise<void> {
	await expect
		.poll(async () => (await logicalLines(page, sessionId)).includes(line), {
			message: `terminal ${sessionId} has a line equal to "${line}"`,
			timeout: 15_000,
		})
		.toBe(true);
}

export const activeElementIn = (page: Page, selector: string) =>
	page.evaluate((s) => !!document.activeElement?.closest(s), selector);
