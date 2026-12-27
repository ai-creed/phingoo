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
	__phingooTerminalRegistry?: {
		logicalLines(id: string): string[];
		cellPoint(id: string, text: string): { x: number; y: number } | null;
	};
	__phingooLinkRequests?: unknown[][];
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

export type PersistedCompanionSettings = {
	splitRatio?: number;
	railPinned?: boolean;
	railWidth?: number;
};

export function persistedCompanionSettings(
	userDataDir: string,
): PersistedCompanionSettings | null {
	try {
		const settings = JSON.parse(
			readFileSync(join(userDataDir, "settings.json"), "utf8"),
		) as { companionViewer?: PersistedCompanionSettings };
		return settings.companionViewer ?? null;
	} catch {
		return null;
	}
}

/** Writes app-wide companion settings through the same IPC the app uses. */
export function writeCompanionSettings(
	page: Page,
	patch: PersistedCompanionSettings,
): Promise<unknown> {
	return page.evaluate(
		(companionViewer) =>
			(
				window as never as {
					phingoo: { settings: { write(p: unknown): Promise<unknown> } };
				}
			).phingoo.settings.write({ companionViewer }),
		patch,
	);
}

// Selectors that later tasks may need to retarget live here, in one place.
// Test ids named in the plan's Task 13 are real; entries marked "assumed" are
// this task's guess at markup Task 13 or 15 still has to build.
export const sel = {
	modeTab: (mode: "files" | "changes" | "commits") =>
		`[data-testid="viewer-mode-${mode}"]`,
	railToggle: '[data-testid="viewer-rail-toggle"]',
	rail: ".shell-review-rail",
	refresh: '[data-testid="viewer-refresh"]',
	stepPrev: '[data-testid="viewer-step-prev"]',
	stepNext: '[data-testid="viewer-step-next"]',
	stepCounter: '[data-testid="viewer-step-counter"]',
	subject: '[data-testid="viewer-subject"]',
	subjectList: '[data-testid="viewer-subject-list"]',
	diffUnified: '[data-testid="viewer-diff-unified"]',
	diffSide: '[data-testid="viewer-diff-side"]',
	state: '[data-testid="viewer-state"]',
	option: '[role="option"]',
	currentOption: '[role="option"][aria-current]',
	// assumed: the pinned caption of the dropdown, a sibling of the scrolling list
	subjectCaption: '[data-testid="viewer-subject-caption"]',
	// assumed: the check mark inside a picker row whose file is marked viewed
	viewedMark: '[data-testid="viewer-viewed-mark"]',
	// the visible glyph span <Icon> renders (the sibling fallback span is hidden)
	icon: ".app-nf",
	diffEditor: ".monaco-diff-editor",
	diffOriginal: ".monaco-diff-editor .editor.original",
	diffModified: ".monaco-diff-editor .editor.modified",

	workArea: ".shell-work-area",
	terminalArea: ".shell-work-area__terminals",
	viewer: '[data-testid="review-expanded-portal"]',
	viewerHeader: ".shell-viewer-header",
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
	// A width read before the renderer has taken the last setSize is stale, and
	// a delta computed from it is applied twice (overshoot). Measure only once
	// the page's viewport matches the window's content width.
	const settledWidth = async () => {
		const contentWidth = await app.evaluate(
			({ BrowserWindow }) =>
				BrowserWindow.getAllWindows()[0]!.getContentSize()[0]!,
		);
		await expect
			.poll(() => page.evaluate(() => window.innerWidth), { timeout: 10_000 })
			.toBe(contentWidth);
		return area.evaluate((el) => el.getBoundingClientRect().width);
	};
	for (let attempt = 0; attempt < 5; attempt++) {
		const width = await settledWidth();
		if (Math.abs(width - target) <= 1) return;
		await app.evaluate(
			({ BrowserWindow }, delta) => {
				const win = BrowserWindow.getAllWindows()[0]!;
				const [w, h] = win.getSize();
				win.setSize(w! + delta, h!);
			},
			Math.round(target - width),
		);
	}
	const width = await settledWidth();
	expect(Math.abs(width - target)).toBeLessThanOrEqual(1);
}

/**
 * The share of pixels inside `rect` (CSS px) that the window actually painted
 * magenta: what is on screen, so a colour covered by a later layer counts 0.
 */
export function magentaShare(
	app: ElectronApplication,
	rect: { x: number; y: number; width: number; height: number },
): Promise<number> {
	return app.evaluate(async ({ BrowserWindow }, r) => {
		const image =
			await BrowserWindow.getAllWindows()[0]!.webContents.capturePage({
				x: Math.round(r.x),
				y: Math.round(r.y),
				width: Math.round(r.width),
				height: Math.round(r.height),
			});
		// BGRA or RGBA by platform: magenta is the same either way.
		const bitmap = image.toBitmap();
		let count = 0;
		for (let i = 0; i + 3 < bitmap.length; i += 4) {
			const [c0, green, c2] = [bitmap[i]!, bitmap[i + 1]!, bitmap[i + 2]!];
			if (c0 - green > 40 && c2 - green > 40) count++;
		}
		return count / (bitmap.length / 4);
	}, rect);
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
	whileClosed?: () => void,
): Promise<LaunchedApp> {
	await closeApp(launched.app);
	whileClosed?.();
	const next = await launchCompanionApp(opts);
	await expect(next.page.getByTestId("shell-layout")).toBeVisible({
		timeout: 30_000,
	});
	await setWorkAreaWidth(next.app, next.page, WIDE_WORK_AREA);
	return next;
}

/** An open dialog hides the rows from a query by role without `includeHidden`. */
type RowOptions = { includeHidden?: boolean };
export const sessionNav = (page: Page, options?: RowOptions) =>
	page.getByRole("navigation", { name: "Worktree sessions", ...options });
export const mainSessionButton = (page: Page, options?: RowOptions) =>
	sessionNav(page, options).getByRole("button", {
		name: / main$/i,
		...options,
	});
export const featureSessionButton = (page: Page, options?: RowOptions) =>
	sessionNav(page, options).getByRole("button", {
		name: /feature-a/i,
		...options,
	});

export async function selectSession(
	page: Page,
	button: ReturnType<typeof mainSessionButton>,
): Promise<void> {
	await button.click();
	await expect(button).toHaveAttribute("data-selected", "true", {
		timeout: 10_000,
	});
}

export async function addWorkspaceByPath(
	page: Page,
	repoPath: string,
): Promise<void> {
	await page
		.getByRole("button", { name: "Load workspace", exact: true })
		.click();
	const path = page.locator("#load-workspace-path");
	await path.fill(repoPath);
	await page.getByRole("button", { name: "Load", exact: true }).click();
	await expect(path).toHaveCount(0);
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

export const inViewer = (page: Page, selector: string) =>
	viewerLocator(page).locator(selector);
export const subjectLabel = (page: Page) => inViewer(page, sel.subject);
export const subjectList = (page: Page) => inViewer(page, sel.subjectList);
export const subjectOptions = (page: Page) =>
	subjectList(page).locator(sel.option);
export const viewerState = (page: Page) => inViewer(page, sel.state);
export const viewedButton = (page: Page) =>
	viewerLocator(page)
		.locator(sel.viewerHeader)
		.getByRole("button", { name: /^(mark )?viewed$/i });

export async function openSubjectList(page: Page): Promise<void> {
	if (!(await subjectList(page).isVisible())) {
		await subjectLabel(page).click();
	}
	await expect(subjectList(page)).toBeVisible();
}

export async function closeSubjectList(page: Page): Promise<void> {
	// Picking a row may or may not close the list; both end in a closed list.
	const closed = await expect(subjectList(page))
		.toBeHidden({ timeout: 1_000 })
		.then(
			() => true,
			() => false,
		);
	if (!closed) await subjectLabel(page).click();
	await expect(subjectList(page)).toBeHidden();
}

export async function pickSubject(
	page: Page,
	rowText: string | RegExp,
): Promise<void> {
	await openSubjectList(page);
	await subjectOptions(page).filter({ hasText: rowText }).first().click();
	await closeSubjectList(page);
}

export async function openViewerInMode(
	page: Page,
	mode: "files" | "changes" | "commits",
): Promise<void> {
	await openViewer(page);
	await inViewer(page, sel.modeTab(mode)).click();
	await expect(inViewer(page, sel.modeTab(mode))).toHaveAttribute(
		"aria-selected",
		"true",
	);
	// The repository was changed on disk by the test; Refresh reads it again.
	await inViewer(page, sel.refresh).click();
}

/**
 * Where the characters of `text` (found inside the element at `selector`) are
 * drawn, against the element's own box. Both in viewport pixels.
 */
export function textRangeInBox(
	page: Page,
	selector: string,
	text: string,
): Promise<{
	found: boolean;
	range: { left: number; right: number };
	box: { left: number; right: number };
	clipped: boolean;
}> {
	return page.evaluate(
		({ selector: css, text: needle }) => {
			const root = document.querySelector(css)!;
			const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
			const nodes: Text[] = [];
			for (let n = walker.nextNode(); n; n = walker.nextNode()) {
				nodes.push(n as Text);
			}
			const full = nodes.map((n) => n.data).join("");
			const start = full.indexOf(needle);
			const box = root.getBoundingClientRect();
			const empty = { left: 0, right: 0 };
			if (start < 0) {
				return {
					found: false,
					range: empty,
					box: { left: box.left, right: box.right },
					clipped: false,
				};
			}
			const locate = (offset: number) => {
				let rest = offset;
				for (const n of nodes) {
					if (rest <= n.data.length) return { node: n, offset: rest };
					rest -= n.data.length;
				}
				return { node: nodes[nodes.length - 1]!, offset: 0 };
			};
			const range = document.createRange();
			const from = locate(start);
			const to = locate(start + needle.length);
			range.setStart(from.node, from.offset);
			range.setEnd(to.node, to.offset);
			const rects = [...range.getClientRects()];
			return {
				found: true,
				range: {
					left: Math.min(...rects.map((r) => r.left)),
					right: Math.max(...rects.map((r) => r.right)),
				},
				box: { left: box.left, right: box.right },
				clipped: root.scrollWidth > root.clientWidth,
			};
		},
		{ selector, text },
	);
}

/** Client coordinates of the first cell of `text` in the terminal's viewport, or null. */
export function cellPoint(
	page: Page,
	sessionId: string,
	text: string,
): Promise<{ x: number; y: number } | null> {
	return page.evaluate(
		({ id, needle }) =>
			(
				window as unknown as CompanionWindow
			).__phingooTerminalRegistry!.cellPoint(id, needle),
		{ id: sessionId, needle: text },
	);
}

async function requireCellPoint(
	page: Page,
	sessionId: string,
	text: string,
): Promise<{ x: number; y: number }> {
	const point = await cellPoint(page, sessionId, text);
	if (!point) {
		throw new Error(`"${text}" is not in terminal ${sessionId}'s viewport`);
	}
	return point;
}

/** Moves the pointer over the first cell of `text`. */
export async function hoverTerminalText(
	page: Page,
	sessionId: string,
	text: string,
): Promise<void> {
	const { x, y } = await requireCellPoint(page, sessionId, text);
	// A first move away from the cell guarantees xterm sees a pointer entering it.
	await page.mouse.move(x + 40, y + 40);
	await page.mouse.move(x, y, { steps: 3 });
}

/** Holds the platform modifier and clicks the first cell of `text`. */
export async function modClickTerminalText(
	page: Page,
	sessionId: string,
	text: string,
): Promise<void> {
	const { x, y } = await requireCellPoint(page, sessionId, text);
	await page.mouse.move(x, y);
	await page.keyboard.down(MOD);
	try {
		await page.mouse.down();
		await page.mouse.up();
	} finally {
		await page.keyboard.up(MOD);
	}
}

/**
 * Whether xterm draws its link underline at the first cell of `text`: the DOM
 * renderer re-creates a hovered link's cells with an inline
 * `text-decoration: underline` (the `xterm-underline-N` classes mark only text
 * the program underlined), so the span holding that cell reports an underline.
 */
export function terminalUnderlineAt(
	page: Page,
	sessionId: string,
	text: string,
): Promise<boolean> {
	return page.evaluate(
		({ id, needle }) => {
			const point = (
				window as unknown as CompanionWindow
			).__phingooTerminalRegistry!.cellPoint(id, needle);
			if (!point) return false;
			const pane = document.querySelector(`[data-terminal-session-id="${id}"]`);
			// elementsFromPoint looks through any overlay stacked above the rows.
			const span = document
				.elementsFromPoint(point.x, point.y)
				.find(
					(el) =>
						pane?.contains(el) &&
						el.parentElement?.parentElement?.matches(".xterm-rows"),
				);
			return span
				? getComputedStyle(span).textDecorationLine.includes("underline")
				: false;
		},
		{ id: sessionId, needle: text },
	);
}

/** Candidate arrays sent to `files.resolveTerminalLinks` since the app started. */
export function linkRequests(page: Page): Promise<unknown[][]> {
	return page.evaluate(() => [
		...((window as unknown as CompanionWindow).__phingooLinkRequests ?? []),
	]);
}
