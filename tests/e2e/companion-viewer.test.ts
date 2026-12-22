/**
 * E2E for the terminal companion viewer, slice 1 (split layout). Written
 * before the UI exists: every test here fails until the split, tab strip,
 * divider and Full handling land.
 * Spec: docs/design-specs/2026-12-21-terminal-companion-viewer-design.md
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
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { createTestRepo, type TestRepo } from "./fixtures/create-test-repo";
import { closeApp } from "./fixtures/close-app";
import {
	MOD,
	NARROW_WORK_AREA,
	THEMES,
	WIDE_WORK_AREA,
	activeElementIn,
	allPaneSessionIds,
	boxOf,
	cellPoint,
	closeButton,
	closeSubjectList,
	magentaShare,
	ensureViewerClosed,
	expectLine,
	expectPresentation,
	featureSessionButton,
	focusSlot,
	fullToggle,
	hoverTerminalText,
	inViewer,
	launchCompanionApp,
	linkRequests,
	logicalLines,
	mainSessionButton,
	modClickTerminalText,
	openSubjectList,
	openViewer,
	openViewerInMode,
	persistedCompanionSettings,
	persistedSession,
	persistedSplitRatio,
	pickSubject,
	resizeCounts,
	restartCompanionApp,
	sel,
	selectSession,
	setTheme,
	setWorkAreaWidth,
	subjectLabel,
	subjectList,
	subjectOptions,
	terminalUnderlineAt,
	textRangeInBox,
	useLayout,
	viewedButton,
	viewerLocator,
	viewerRatio,
	viewerState,
	visibleTerminalSessionId,
	workAreaLocator,
	writeCompanionSettings,
	type LaunchedApp,
} from "./helpers/companion";
import { git, makeCommitChain, resetRepo, shortSha } from "./helpers/repo-git";
import { makeCortexFixtureDb } from "../unit/code-nav/helpers/make-cortex-fixture-db";

let repo: TestRepo;
let userDataDir: string;
let launched: LaunchedApp;
let app: ElectronApplication;
let page: Page;

const mainId = () => repo.repoPath;
const featureId = () => repo.worktreePath;
const launchOpts = () => ({ repoPath: repo.repoPath, userDataDir });

function adopt(next: LaunchedApp) {
	launched = next;
	app = next.app;
	page = next.page;
}

test.beforeAll(async () => {
	repo = createTestRepo();
	userDataDir = realpathSync(mkdtempSync(join(tmpdir(), "cv-e2e-")));
	adopt(await launchCompanionApp(launchOpts()));

	await page.getByRole("button", { name: "Browse" }).click();
	await expect(page.locator("#repo-path")).toHaveValue(repo.repoPath);
	await page.getByRole("button", { name: "Load" }).click();
	await mainSessionButton(page).click();
	await expect(page.getByTestId("shell-layout")).toBeVisible({
		timeout: 15_000,
	});
	// Lets the restart tests come back to the same workspace without a prompt.
	await page.evaluate(() =>
		(
			window as never as {
				phingoo: { settings: { write(p: unknown): Promise<unknown> } };
			}
		).phingoo.settings.write({ restorePreference: "alwaysRestore" }),
	);
	await setWorkAreaWidth(app, page, WIDE_WORK_AREA);
}, 120_000);

test.afterAll(async () => {
	try {
		await closeApp(app);
	} finally {
		rmSync(userDataDir, { recursive: true, force: true });
		repo?.cleanup();
	}
}, 90_000);

test.beforeEach(async () => {
	await setTheme(page, "dark");
	await page.emulateMedia({ reducedMotion: "no-preference" });
	await setWorkAreaWidth(app, page, WIDE_WORK_AREA);
	await selectSession(page, mainSessionButton(page));
	await ensureViewerClosed(page);
});

const slotStatuses = () =>
	page
		.locator(sel.tab)
		.evaluateAll((tabs) => tabs.map((t) => t.getAttribute("data-status")));

async function waitForQuiet() {
	await page.waitForTimeout(600);
}

async function expectResizeDeltas(
	before: Record<string, number>,
	expected: Record<string, number>,
) {
	const after = await resizeCounts(page);
	for (const [id, delta] of Object.entries(expected)) {
		expect(
			(after[id] ?? 0) - (before[id] ?? 0),
			`resize count change for ${id}`,
		).toBe(delta);
	}
}

test("AC1: two terminals, one shown, tab strip, viewer on the right", async () => {
	test.setTimeout(120_000);
	await useLayout(page, "2-v", 2);

	await openViewer(page);
	await expect(page.locator(sel.visiblePane)).toHaveCount(1);
	const tabs = page.locator(sel.tab);
	await expect(tabs).toHaveCount(2);
	expect((await slotStatuses()).every((s) => !!s)).toBe(true);

	const terminals = await boxOf(page, sel.terminalArea);
	const divider = await boxOf(page, sel.divider);
	const viewer = await boxOf(page, sel.viewer);
	expect(terminals.x + terminals.width).toBeLessThanOrEqual(divider.x + 1);
	expect(divider.x + divider.width).toBeLessThanOrEqual(viewer.x + 7);
	expect(terminals.x).toBeLessThan(divider.x);
	expect(divider.x).toBeLessThan(viewer.x + viewer.width);

	await page.keyboard.press(`${MOD}+j`);
	await expect(viewerLocator(page)).toHaveCount(0);
});

test("AC2: typing in the visible terminal reaches the PTY", async () => {
	test.setTimeout(120_000);
	await useLayout(page, "1", 1);
	await openViewer(page);
	await expectPresentation(page, "split");

	const id = await visibleTerminalSessionId(page);
	await page.locator(`${sel.visiblePane} .xterm`).click();
	await page.keyboard.type("echo companion-ok\n");
	await expectLine(page, id, "companion-ok");
});

test("AC3: clicking the other tab shows that terminal with its earlier output", async () => {
	test.setTimeout(120_000);
	await useLayout(page, "2-v", 2);
	const idB = await focusSlot(page, 1);
	await page.keyboard.type("echo MARKER_B\n");
	await expectLine(page, idB, "MARKER_B");
	// Slot 0 becomes the active slot, so B is hidden when the viewer opens.
	const idA = await focusSlot(page, 0);

	await openViewer(page);
	expect(await visibleTerminalSessionId(page)).toBe(idA);
	await waitForQuiet();
	const before = await resizeCounts(page);

	const tabB = page.locator(sel.tab).nth(1);
	await tabB.click();

	expect(await visibleTerminalSessionId(page)).toBe(idB);
	expect(await logicalLines(page, idB)).toContain("MARKER_B");
	await expect(tabB).toHaveAttribute("aria-selected", "true");
	await expect
		.poll(
			async () => ((await resizeCounts(page))[idB] ?? 0) - (before[idB] ?? 0),
		)
		.toBe(1);
	await waitForQuiet();
	await expectResizeDeltas(before, { [idB]: 1 });

	await page.keyboard.type("echo FRESH_B\n");
	await expectLine(page, idB, "FRESH_B");
});

test("AC4: the stored layout and slot processes are untouched by the viewer", async () => {
	test.setTimeout(120_000);
	await useLayout(page, "2-v", 2);
	const snapshot = () => {
		const s = persistedSession(userDataDir, mainId());
		return s
			? [JSON.stringify(s.terminalLayoutId), JSON.stringify(s.slotProcessIds)]
			: null;
	};
	await expect
		.poll(
			() =>
				persistedSession(userDataDir, mainId())?.slotProcessIds?.filter(Boolean)
					.length,
		)
		.toBe(2);
	const before = snapshot();

	await expect(page.locator(sel.visiblePane)).toHaveCount(2);
	await expect(page.locator(sel.tab)).toHaveCount(0);

	await openViewer(page);
	await expect
		.poll(() => persistedSession(userDataDir, mainId())?.viewerOpen)
		.toBe(true);
	expect(snapshot()).toEqual(before);
	await expect(page.locator(sel.visiblePane)).toHaveCount(1);
	await expect(page.locator(sel.tab)).toHaveCount(2);

	await page.keyboard.press(`${MOD}+j`);
	await expect(viewerLocator(page)).toHaveCount(0);
	await expect
		.poll(() => persistedSession(userDataDir, mainId())?.viewerOpen)
		.toBe(false);
	expect(snapshot()).toEqual(before);
	// Closing shows the stored grid again, not the one-slot companion view.
	await expect(page.locator(sel.visiblePane)).toHaveCount(2);
	await expect(page.locator(sel.tab)).toHaveCount(0);
});

type Layout = { id: "1" | "2-v" | "2-h"; slots: number; label: string };
const AC5_LAYOUTS: Layout[] = [
	{ id: "1", slots: 1, label: "single slot" },
	{ id: "2-h", slots: 2, label: "two stacked slots" },
	{ id: "2-v", slots: 2, label: "two side-by-side slots at ratio 0.5" },
];

for (const layout of AC5_LAYOUTS) {
	test(`AC5: one resize to the active terminal only (${layout.label})`, async () => {
		test.setTimeout(120_000);
		await useLayout(page, layout.id, layout.slots);
		const active = await focusSlot(page, 0);
		const others = (await allPaneSessionIds(page)).filter(
			(id) => id !== active,
		);
		await waitForQuiet();

		const beforeOpen = await resizeCounts(page);
		await openViewer(page);
		await expect
			.poll(
				async () =>
					((await resizeCounts(page))[active] ?? 0) - (beforeOpen[active] ?? 0),
			)
			.toBe(1);
		await waitForQuiet();
		await expectResizeDeltas(beforeOpen, {
			[active]: 1,
			...Object.fromEntries(others.map((id) => [id, 0])),
		});

		const beforeClose = await resizeCounts(page);
		await page.keyboard.press(`${MOD}+j`);
		await expect(viewerLocator(page)).toHaveCount(0);
		await expect
			.poll(
				async () =>
					((await resizeCounts(page))[active] ?? 0) -
					(beforeClose[active] ?? 0),
			)
			.toBe(1);
		await waitForQuiet();
		await expectResizeDeltas(beforeClose, { [active]: 1 });
	});
}

test("AC5: one resize to the active terminal only (single slot, forced Full)", async () => {
	test.setTimeout(120_000);
	await useLayout(page, "1", 1);
	const active = await focusSlot(page, 0);
	await setWorkAreaWidth(app, page, NARROW_WORK_AREA);
	await waitForQuiet();

	const beforeOpen = await resizeCounts(page);
	await openViewer(page);
	await expectPresentation(page, "forced-full");
	await expect
		.poll(
			async () =>
				((await resizeCounts(page))[active] ?? 0) - (beforeOpen[active] ?? 0),
		)
		.toBe(1);
	await waitForQuiet();
	await expectResizeDeltas(beforeOpen, { [active]: 1 });

	const beforeClose = await resizeCounts(page);
	await page.keyboard.press(`${MOD}+j`);
	await expect(viewerLocator(page)).toHaveCount(0);
	await expect
		.poll(
			async () =>
				((await resizeCounts(page))[active] ?? 0) - (beforeClose[active] ?? 0),
		)
		.toBe(1);
	await waitForQuiet();
	await expectResizeDeltas(beforeClose, { [active]: 1 });
});

test("AC6: ten open and close cycles leave the logical lines unchanged", async () => {
	test.setTimeout(180_000);
	await useLayout(page, "1", 1);
	const id = await visibleTerminalSessionId(page);
	await page.locator(`${sel.visiblePane} .xterm`).click();
	// 300 zeros is wider than any terminal this window gives.
	await page.keyboard.type("seq 1 200; printf '%0300d\\n' 0\n");
	await expectLine(page, id, "200");
	await expectLine(page, id, "0".repeat(300));
	await waitForQuiet();
	const recorded = await logicalLines(page, id);

	for (let cycle = 0; cycle < 10; cycle++) {
		await openViewer(page);
		await expectPresentation(page, "split");
		await page.waitForTimeout(150);
		await page.keyboard.press(`${MOD}+j`);
		await expect(viewerLocator(page)).toHaveCount(0);
		await page.waitForTimeout(150);
	}
	await waitForQuiet();

	expect(await logicalLines(page, id)).toEqual(recorded);
});

async function dragDividerTo(x: number) {
	const divider = await boxOf(page, sel.divider);
	const y = divider.y + divider.height / 2;
	await page.mouse.move(divider.x + divider.width / 2, y);
	await page.mouse.down();
	await page.mouse.move(x, y, { steps: 10 });
	await page.mouse.up();
}

function expectRatio(actual: number, expected: number, workAreaWidth: number) {
	expect(Math.abs(actual - expected) * workAreaWidth).toBeLessThanOrEqual(1);
}

test("AC7: drag clamps to 30-70%, the ratio persists, is app-wide, and double-click resets", async () => {
	test.setTimeout(240_000);
	await selectSession(page, featureSessionButton(page));
	await ensureViewerClosed(page);
	await selectSession(page, mainSessionButton(page));
	await openViewer(page);
	const area = await boxOf(page, sel.workArea);

	await dragDividerTo(area.x + 2);
	expectRatio(await viewerRatio(page), 0.7, area.width);
	await dragDividerTo(area.x + area.width - 2);
	expectRatio(await viewerRatio(page), 0.3, area.width);
	await expect.poll(() => persistedSplitRatio(userDataDir)).toBeCloseTo(0.3, 2);
	await expect
		.poll(() => persistedSession(userDataDir, mainId())?.viewerOpen)
		.toBe(true);

	adopt(await restartCompanionApp(launched, launchOpts()));
	await expect(viewerLocator(page)).toBeVisible({ timeout: 20_000 });
	const restored = await boxOf(page, sel.workArea);
	expectRatio(await viewerRatio(page), 0.3, restored.width);

	await selectSession(page, featureSessionButton(page));
	await openViewer(page);
	expectRatio(
		await viewerRatio(page),
		0.3,
		(await boxOf(page, sel.workArea)).width,
	);

	await page.locator(sel.divider).dblclick();
	expectRatio(
		await viewerRatio(page),
		0.5,
		(await boxOf(page, sel.workArea)).width,
	);
	await expect.poll(() => persistedSplitRatio(userDataDir)).toBeCloseTo(0.5, 2);
	await expect
		.poll(() => persistedSession(userDataDir, featureId())?.viewerOpen)
		.toBe(true);

	adopt(await restartCompanionApp(launched, launchOpts()));
	await expect(viewerLocator(page)).toBeVisible({ timeout: 20_000 });
	expectRatio(
		await viewerRatio(page),
		0.5,
		(await boxOf(page, sel.workArea)).width,
	);
	await ensureViewerClosed(page);
});

test("AC8: viewer state is per session, with mode and file, and survives a restart", async () => {
	test.setTimeout(240_000);
	await selectSession(page, mainSessionButton(page));
	await ensureViewerClosed(page);
	await selectSession(page, featureSessionButton(page));
	await ensureViewerClosed(page);
	await openViewer(page);
	await viewerLocator(page)
		.getByRole("tab", { name: /^Changes/ })
		.click();
	// The rail lists the changed files today; once it is hidden by default,
	// stepping with the shortcut selects the first one.
	const row = viewerLocator(page)
		.locator(".shell-list__item", { hasText: "src/index.ts" })
		.first();
	if (await row.isVisible({ timeout: 5_000 }).catch(() => false)) {
		await row.click();
	} else {
		await page.keyboard.press(`${MOD}+.`);
	}
	await expect
		.poll(
			() => persistedSession(userDataDir, featureId())?.selectedChangedFilePath,
		)
		.not.toBeNull();
	await expect
		.poll(() => persistedSession(userDataDir, featureId())?.viewerOpen)
		.toBe(true);
	const recordA = () => {
		const s = persistedSession(userDataDir, featureId())!;
		return {
			open: s.viewerOpen,
			mode: s.reviewMode,
			file: s.selectedChangedFilePath,
		};
	};
	const expected = recordA();
	expect(expected.mode).toBe("changes");
	const file = expected.file!;

	// What the viewer shows: the Changes tab is the selected mode tab, and the
	// selected changed file's path is on screen inside the viewer.
	const expectViewerShowsChangesOn = async () => {
		await expect(
			viewerLocator(page).getByRole("tab", { name: /^Changes/ }),
		).toHaveAttribute("aria-selected", "true", { timeout: 15_000 });
		await expect(
			viewerLocator(page).getByText(file, { exact: false }).first(),
		).toBeVisible({ timeout: 15_000 });
		await expect.poll(recordA).toEqual(expected);
	};
	await expectViewerShowsChangesOn();

	await selectSession(page, mainSessionButton(page));
	await expect(viewerLocator(page)).toHaveCount(0);
	await selectSession(page, featureSessionButton(page));
	await expect(viewerLocator(page)).toBeVisible();
	await expectViewerShowsChangesOn();

	adopt(await restartCompanionApp(launched, launchOpts()));
	await expect(viewerLocator(page)).toBeVisible({ timeout: 20_000 });
	await expectViewerShowsChangesOn();
	await selectSession(page, mainSessionButton(page));
	await expect(viewerLocator(page)).toHaveCount(0);
});

test("AC9: Full on and off sends no resize, keeps the hidden terminal hidden and the box unchanged", async () => {
	test.setTimeout(120_000);
	await useLayout(page, "2-h", 2);
	const active = await focusSlot(page, 0);
	const hidden = (await allPaneSessionIds(page)).find((id) => id !== active)!;
	await openViewer(page);
	await expectPresentation(page, "split");
	await waitForQuiet();

	const box = await boxOf(page, sel.terminalArea);
	const hiddenPane = page.locator(
		`.shell-terminal-pane[data-terminal-session-id="${hidden}"]`,
	);

	const before = await resizeCounts(page);
	await fullToggle(page).click();
	await expectPresentation(page, "full");
	await waitForQuiet();
	expect(await resizeCounts(page)).toEqual(before);
	await expect(hiddenPane).toHaveAttribute("aria-hidden", "true");
	expect(await boxOf(page, sel.terminalArea)).toEqual(box);

	await fullToggle(page).click();
	await expectPresentation(page, "split");
	await waitForQuiet();
	expect(await resizeCounts(page)).toEqual(before);
	await expect(hiddenPane).toHaveAttribute("aria-hidden", "true");
	expect(await boxOf(page, sel.terminalArea)).toEqual(box);
	const terminals = await boxOf(page, sel.terminalArea);
	const viewer = await boxOf(page, sel.viewer);
	expect(viewer.x).toBeGreaterThanOrEqual(terminals.x + terminals.width - 1);
});

test("AC10: below the minimum width the viewer is forced Full and the field is untouched", async () => {
	test.setTimeout(120_000);
	await useLayout(page, "1", 1);
	await openViewer(page);
	await expectPresentation(page, "split");

	await setWorkAreaWidth(app, page, NARROW_WORK_AREA);
	await expectPresentation(page, "forced-full");
	const area = await boxOf(page, sel.workArea);
	const viewer = await boxOf(page, sel.viewer);
	expect(viewer.x).toBeLessThanOrEqual(area.x + 1);
	expect(viewer.width).toBeGreaterThanOrEqual(area.width - 1);
	await expect(fullToggle(page)).toBeDisabled();
	expect(persistedSession(userDataDir, mainId())?.viewerFull).toBe(false);

	await setWorkAreaWidth(app, page, WIDE_WORK_AREA);
	await expectPresentation(page, "split");
	expect(persistedSession(userDataDir, mainId())?.viewerFull).toBe(false);
});

const activeInViewer = () => activeElementIn(page, ".shell-companion-viewer");
const activeInTerminal = () => activeElementIn(page, ".xterm");

test("AC11: Esc rules for the terminal, split, voluntary Full and forced Full", async () => {
	test.setTimeout(180_000);
	await useLayout(page, "1", 1);
	const persistedFull = () =>
		persistedSession(userDataDir, mainId())?.viewerFull;

	// Esc in the terminal never closes the viewer.
	await openViewer(page);
	await page.locator(`${sel.visiblePane} .xterm`).click();
	await page.keyboard.press("Escape");
	await expect(viewerLocator(page)).toBeVisible();

	// Split: Esc in the viewer closes it.
	await viewerLocator(page).focus();
	await page.keyboard.press("Escape");
	await expect(viewerLocator(page)).toHaveCount(0);

	// Voluntary Full with a live terminal: two steps, focus stays in the viewer between them.
	await openViewer(page);
	await fullToggle(page).click();
	await expectPresentation(page, "full");
	await page.keyboard.press("Escape");
	await expectPresentation(page, "split");
	await expect.poll(persistedFull).toBe(false);
	expect(await activeInViewer()).toBe(true);
	expect(await activeInTerminal()).toBe(false);
	await page.keyboard.press("Escape");
	await expect(viewerLocator(page)).toHaveCount(0);
	expect(await activeInTerminal()).toBe(true);

	// Voluntary Full, symbol search focused through the code-nav shortcut.
	await openViewer(page);
	await fullToggle(page).click();
	await expectPresentation(page, "full");
	await page.keyboard.press(`${MOD}+t`);
	await expect(page.getByTestId("symbol-search-input")).toBeFocused();
	await page.keyboard.press("Escape");
	await expectPresentation(page, "split");
	await expect(viewerLocator(page)).toBeVisible();
	expect(await activeInViewer()).toBe(true);
	await page.keyboard.press("Escape");
	await expect(viewerLocator(page)).toHaveCount(0);
	expect(await activeInTerminal()).toBe(true);

	// Forced Full with the field false: one Esc closes, field stays false.
	await setWorkAreaWidth(app, page, NARROW_WORK_AREA);
	await openViewer(page);
	await expectPresentation(page, "forced-full");
	await viewerLocator(page).focus();
	await page.keyboard.press("Escape");
	await expect(viewerLocator(page)).toHaveCount(0);
	expect(persistedFull()).toBe(false);

	// Forced Full with the field true (set while wide): one Esc closes, field stays true.
	await setWorkAreaWidth(app, page, WIDE_WORK_AREA);
	await openViewer(page);
	await fullToggle(page).click();
	await expect.poll(persistedFull).toBe(true);
	await setWorkAreaWidth(app, page, NARROW_WORK_AREA);
	await expectPresentation(page, "forced-full");
	await viewerLocator(page).focus();
	await page.keyboard.press("Escape");
	await expect(viewerLocator(page)).toHaveCount(0);
	expect(persistedFull()).toBe(true);
});

test("fresh open after Full is the split", async () => {
	test.setTimeout(120_000);
	await useLayout(page, "1", 1);
	await openViewer(page);
	await fullToggle(page).click();
	await expectPresentation(page, "full");
	await closeButton(page).click();
	await expect(viewerLocator(page)).toHaveCount(0);

	await openViewer(page);
	await expectPresentation(page, "split");
});

for (const theme of THEMES) {
	test(`AC12 [${theme}]: the terminal dims only while focus is in the viewer`, async () => {
		test.setTimeout(120_000);
		await useLayout(page, "1", 1);
		await setTheme(page, theme);
		await openViewer(page);
		await expectPresentation(page, "split");

		const read = () =>
			page.evaluate((dimSelector) => {
				const dim = document.querySelector(dimSelector)!;
				const style = getComputedStyle(dim);
				return {
					opacity: Number.parseFloat(style.opacity),
					pointerEvents: style.pointerEvents,
					transitionDuration: style.transitionDuration,
					token: Number.parseFloat(
						getComputedStyle(document.documentElement).getPropertyValue(
							"--viewer-dim-opacity",
						),
					),
				};
			}, sel.dim);

		await viewerLocator(page).focus();
		await expect
			.poll(async () => (await read()).opacity)
			.toBeCloseTo((await read()).token, 2);
		expect((await read()).token).toBeGreaterThan(0);
		expect((await read()).pointerEvents).toBe("none");

		// The dimmed terminal still takes the click.
		await page.locator(`${sel.visiblePane} .xterm`).click();
		expect(await activeElementIn(page, ".xterm")).toBe(true);
		await expect.poll(async () => (await read()).opacity).toBe(0);

		// The pointer over the viewer is not focus: hovering never dims.
		await viewerLocator(page).hover();
		await page.waitForTimeout(400);
		expect(await activeElementIn(page, ".xterm")).toBe(true);
		expect((await read()).opacity).toBe(0);

		await viewerLocator(page).focus();
		await page.emulateMedia({ reducedMotion: "reduce" });
		await expect
			.poll(async () => (await read()).transitionDuration)
			.toMatch(/^0s(, 0s)*$/);

		await page.emulateMedia({ reducedMotion: "no-preference" });
		await fullToggle(page).click();
		await expectPresentation(page, "full");
		await viewerLocator(page).focus();
		await expect.poll(async () => (await read()).opacity).toBe(0);
	});
}

const readPx = (value: string) =>
	[...value.matchAll(/(-?\d+(?:\.\d+)?)px/g)].map((m) =>
		Number.parseFloat(m[1]!),
	);

for (const theme of THEMES) {
	test(`AC13 [${theme}]: viewer edges align with the terminal area; shadow falls left only`, async () => {
		test.setTimeout(120_000);
		await useLayout(page, "1", 1);
		await setTheme(page, theme);
		await openViewer(page);
		await expectPresentation(page, "split");

		const terminals = await boxOf(page, sel.terminalArea);
		const viewer = await boxOf(page, sel.viewer);
		expect(Math.abs(viewer.y - terminals.y)).toBeLessThanOrEqual(0.5);
		expect(
			Math.abs(viewer.y + viewer.height - (terminals.y + terminals.height)),
		).toBeLessThanOrEqual(0.5);

		const area = await workAreaLocator(page).evaluate((el) => {
			const style = getComputedStyle(el);
			return { overflowX: style.overflowX, overflowY: style.overflowY };
		});
		expect(area).toEqual({ overflowX: "hidden", overflowY: "hidden" });

		const shadow = await viewerLocator(page).evaluate(
			(el) => getComputedStyle(el).boxShadow,
		);
		const [offsetX, offsetY] = readPx(shadow);
		expect(offsetX).toBeLessThan(0);
		expect(offsetY).toBe(0);

		// The shadow must reach the screen over the terminal, dimmed or not: paint
		// it vivid and count what shows in a strip just left of the edge.
		const strip = {
			x: viewer.x - 8,
			y: viewer.y + viewer.height / 2 - 10,
			width: 6,
			height: 20,
		};
		const paintShadow = (color: string | null) =>
			viewerLocator(page).evaluate((el, c) => {
				if (c === null)
					(el as HTMLElement).style.removeProperty("--viewer-edge-shadow");
				else (el as HTMLElement).style.setProperty("--viewer-edge-shadow", c);
			}, color);
		try {
			await paintShadow("transparent");
			await page.waitForTimeout(100);
			expect(await magentaShare(app, strip)).toBe(0);
			await paintShadow("rgb(255 0 255)");
			// Most of the strip, not a sliver at the edge line.
			await expect
				.poll(() => magentaShare(app, strip), { timeout: 5_000 })
				.toBeGreaterThan(0.6);

			await page.emulateMedia({ reducedMotion: "reduce" });
			await viewerLocator(page).focus();
			await expect
				.poll(() =>
					page
						.locator(sel.dim)
						.evaluate((el) => Number.parseFloat(getComputedStyle(el).opacity)),
				)
				.toBeGreaterThan(0);
			await expect
				.poll(() => magentaShare(app, strip), { timeout: 5_000 })
				.toBeGreaterThan(0.6);
		} finally {
			await paintShadow(null);
			await page.emulateMedia({ reducedMotion: "no-preference" });
		}
	});

	test(`elevation tokens [${theme}]: header, body and left edge use the theme tokens`, async () => {
		test.setTimeout(120_000);
		await useLayout(page, "1", 1);
		await setTheme(page, theme);
		await openViewer(page);
		await expectPresentation(page, "split");

		const resolved = await page.evaluate(
			({ viewer, header, body }) => {
				const resolve = (
					token: string,
					property: "backgroundColor" | "borderLeftColor",
				) => {
					const probe = document.createElement("div");
					if (property === "backgroundColor") {
						probe.style.backgroundColor = `var(${token})`;
					} else {
						probe.style.borderLeft = `1px solid var(${token})`;
					}
					document.body.appendChild(probe);
					const value = getComputedStyle(probe)[property];
					probe.remove();
					return value;
				};
				const root = document.querySelector(viewer)!;
				return {
					header: getComputedStyle(root.querySelector(header)!).backgroundColor,
					body: getComputedStyle(root.querySelector(body)!).backgroundColor,
					edge: getComputedStyle(root).borderLeftColor,
					secondary: resolve("--secondary", "backgroundColor"),
					popover: resolve("--popover", "backgroundColor"),
					muted: resolve("--muted-foreground", "borderLeftColor"),
				};
			},
			{ viewer: sel.viewer, header: sel.viewerHeader, body: sel.viewerBody },
		);
		expect(resolved.header).toBe(resolved.secondary);
		expect(resolved.body).toBe(resolved.popover);
		expect(resolved.edge).toBe(resolved.muted);
	});
}

test("AC14: the REVIEW bar is hidden while the viewer is open and back when it closes", async () => {
	test.setTimeout(120_000);
	await useLayout(page, "1", 1);
	const bar = page.getByTestId("review-chipbar");
	await expect(bar).toBeVisible();
	await openViewer(page);
	await expect(bar).toBeHidden();
	await page.keyboard.press(`${MOD}+j`);
	await expect(viewerLocator(page)).toHaveCount(0);
	await expect(bar).toBeVisible();
});

test("focus toggle from a text field inside the viewer reaches the terminal and back", async () => {
	test.setTimeout(120_000);
	await useLayout(page, "1", 1);
	await openViewer(page);
	await page.keyboard.press(`${MOD}+t`);
	const input = page.getByTestId("symbol-search-input");
	await expect(input).toBeFocused({ timeout: 10_000 });

	await page.keyboard.press(`${MOD}+'`);
	await expect.poll(() => activeElementIn(page, ".xterm")).toBe(true);

	await page.keyboard.press(`${MOD}+'`);
	await expect
		.poll(() => activeElementIn(page, ".shell-companion-viewer"))
		.toBe(true);
});

test("the open shortcut closes the viewer from its symbol search field", async () => {
	test.setTimeout(120_000);
	await useLayout(page, "1", 1);
	await openViewer(page);
	await page.keyboard.press(`${MOD}+t`);
	await expect(page.getByTestId("symbol-search-input")).toBeFocused({
		timeout: 10_000,
	});

	await page.keyboard.press(`${MOD}+j`);
	await expect(viewerLocator(page)).toHaveCount(0);
});

test("focus toggle: the shortcut moves focus between the terminal and the viewer", async () => {
	test.setTimeout(120_000);
	await useLayout(page, "1", 1);
	await openViewer(page);
	await page.locator(`${sel.visiblePane} .xterm`).click();
	expect(await activeElementIn(page, ".xterm")).toBe(true);

	await page.keyboard.press(`${MOD}+'`);
	await expect
		.poll(() => activeElementIn(page, ".shell-companion-viewer"))
		.toBe(true);

	await page.keyboard.press(`${MOD}+'`);
	await expect.poll(() => activeElementIn(page, ".xterm")).toBe(true);
});

// ---------------------------------------------------------------------------
// Slice 2: viewer chrome. Written before the header, picker, stepping, rail
// pin, diff layout and states exist; every test below fails until Tasks 13-15.
// ---------------------------------------------------------------------------

test.describe("viewer chrome (slice 2)", () => {
	const mainRepoPath = () => repo.repoPath;
	let baseSha: string;

	test.beforeAll(() => {
		baseSha = git(mainRepoPath(), "rev-parse", "HEAD");
		// The fixture's linked worktree sits inside the repo, which would show up
		// as an untracked entry and keep the main worktree from ever being clean.
		appendFileSync(
			join(mainRepoPath(), ".git", "info", "exclude"),
			"\n.worktrees/\n",
		);
		expect(
			git(mainRepoPath(), "status", "--short", "--untracked-files=all"),
		).toBe("");
	});

	// Each test edits the main worktree's files and history on disk, so every
	// test starts from, and leaves, the one commit the fixture was created with.
	test.beforeEach(async () => {
		resetRepo(mainRepoPath(), baseSha);
		await writeCompanionSettings(page, { railPinned: false, splitRatio: 0.5 });
		await expect
			.poll(() => persistedCompanionSettings(userDataDir))
			.toMatchObject({ railPinned: false, splitRatio: 0.5 });
	});

	test.afterEach(() => {
		resetRepo(mainRepoPath(), baseSha);
	});

	const inlineDiff = () => inViewer(page, sel.diffOriginal);
	const modifiedPane = () => inViewer(page, sel.diffModified);

	test("AC15: a diff is unified in split; Side by side switches to Full; narrow forced Full renders two panes", async () => {
		test.setTimeout(180_000);
		writeFileSync(
			join(mainRepoPath(), "src", "index.ts"),
			'export const hello = "ac15";\n',
		);
		await openViewerInMode(page, "changes");
		await pickSubject(page, "src/index.ts");
		await expectPresentation(page, "split");
		await expect(modifiedPane()).toBeVisible();
		await expect(inlineDiff()).toBeHidden();

		await inViewer(page, sel.diffSide).click();
		await expectPresentation(page, "full");
		await expect(inlineDiff()).toBeVisible();
		await expect(modifiedPane()).toBeVisible();
		await expect
			.poll(() => persistedSession(userDataDir, mainId())?.viewerFull)
			.toBe(true);

		await fullToggle(page).click();
		await expectPresentation(page, "split");
		await expect
			.poll(() => persistedSession(userDataDir, mainId())?.viewerFull)
			.toBe(false);
		await expect(modifiedPane()).toBeVisible();
		await expect(inlineDiff()).toBeHidden();

		await setWorkAreaWidth(app, page, NARROW_WORK_AREA);
		await expectPresentation(page, "forced-full");
		await expect(fullToggle(page)).toBeDisabled();
		await expect(modifiedPane()).toBeVisible();
		await expect(inlineDiff()).toBeHidden();

		await inViewer(page, sel.diffSide).click();
		await expect(inlineDiff()).toBeVisible();
		await expect(modifiedPane()).toBeVisible();
		await expectPresentation(page, "forced-full");
		await expect
			.poll(() => persistedSession(userDataDir, mainId())?.viewerFull)
			.toBe(false);

		await setWorkAreaWidth(app, page, WIDE_WORK_AREA);
		await expectPresentation(page, "split");
		await expect(modifiedPane()).toBeVisible();
		await expect(inlineDiff()).toBeHidden();
		await expect
			.poll(() => persistedSession(userDataDir, mainId())?.viewerFull)
			.toBe(false);
	});

	test("AC16: the rail is hidden on first open, the Tree toggle pins it, and it stays pinned after a restart", async () => {
		test.setTimeout(240_000);
		await openViewer(page);
		await expect(inViewer(page, sel.railToggle)).toBeVisible();
		await expect(inViewer(page, sel.rail)).toHaveCount(0);

		await inViewer(page, sel.railToggle).click();
		await expect(inViewer(page, sel.rail)).toBeVisible();
		await expect
			.poll(() => persistedCompanionSettings(userDataDir)?.railPinned)
			.toBe(true);
		await expect
			.poll(() => persistedSession(userDataDir, mainId())?.viewerOpen)
			.toBe(true);

		// The pin is app-wide: another session's viewer draws the rail too.
		const expectRailInFeatureSession = async () => {
			await selectSession(page, featureSessionButton(page));
			await ensureViewerClosed(page);
			await openViewer(page);
			await expect(inViewer(page, sel.rail)).toBeVisible();
			await ensureViewerClosed(page);
			await selectSession(page, mainSessionButton(page));
			await expect(viewerLocator(page)).toBeVisible();
		};
		await expectRailInFeatureSession();

		adopt(await restartCompanionApp(launched, launchOpts()));
		await expect(viewerLocator(page)).toBeVisible({ timeout: 20_000 });
		await expect(inViewer(page, sel.rail)).toBeVisible();
		await expectRailInFeatureSession();

		await inViewer(page, sel.railToggle).click();
		await expect(inViewer(page, sel.rail)).toHaveCount(0);
		await expect
			.poll(() => persistedCompanionSettings(userDataDir)?.railPinned)
			.toBe(false);
	});

	test("AC17: the Changes picker lists every changed file with its status and viewed mark, and choosing one shows its diff", async () => {
		test.setTimeout(180_000);
		const root = mainRepoPath();
		writeFileSync(
			join(root, "src", "index.ts"),
			'export const ac17Marker = "modified";\n',
		);
		rmSync(join(root, "README.md"));
		writeFileSync(
			join(root, "src", "added.ts"),
			"export const ac17Added = true;\n",
		);
		git(root, "add", "src/added.ts");
		const expected = [
			{ path: "src/index.ts", status: "M", diff: "ac17Marker" },
			{ path: "README.md", status: "D", diff: "Test Repo" },
			{ path: "src/added.ts", status: "A", diff: "ac17Added" },
		];

		await openViewerInMode(page, "changes");
		await pickSubject(page, "src/index.ts");
		await viewedButton(page).click();
		const progress = inViewer(page, '[data-testid="viewer-progress"]');
		await expect(progress).toBeVisible();
		await expect(progress).toContainText("1/3");
		await expect(progress).toHaveAttribute("title", "1/3 viewed");
		await expect(inViewer(page, sel.viewerHeader)).toContainText("1/3 viewed");

		await openSubjectList(page);
		const rows = subjectOptions(page);
		await expect(rows).toHaveCount(3);
		for (const file of expected) {
			const row = rows.filter({ hasText: file.path });
			await expect(row).toHaveCount(1);
			await expect(row).toHaveText(
				new RegExp(`^\\s*${file.status}\\s*${file.path.replace(".", "\\.")}`),
			);
		}
		await expect(subjectList(page).locator(sel.viewedMark)).toHaveCount(1);
		await expect(
			rows.filter({ hasText: "src/index.ts" }).locator(sel.viewedMark),
		).toHaveCount(1);

		const secondText = await rows.nth(1).innerText();
		const second = expected.find((file) => secondText.includes(file.path))!;
		await rows.nth(1).click();
		await closeSubjectList(page);
		await expect(subjectLabel(page)).toContainText(second.path);
		await expect(inViewer(page, sel.diffEditor)).toContainText(second.diff);
	});

	test("AC18: stepping commits with the buttons and the keys stops at both ends, and Files has no step controls", async () => {
		test.setTimeout(240_000);
		await useLayout(page, "1", 1);
		const root = mainRepoPath();
		const [c1, c2, c3] = makeCommitChain(root, [
			"ac18 first",
			"ac18 second",
			"ac18 third",
		]) as [string, string, string];
		const short = {
			c1: shortSha(root, c1),
			c2: shortSha(root, c2),
			c3: shortSha(root, c3),
		};
		const expectSelected = async (which: keyof typeof short) => {
			await expect(subjectLabel(page)).toContainText(short[which]);
			for (const other of Object.keys(short) as Array<keyof typeof short>) {
				if (other !== which) {
					await expect(subjectLabel(page)).not.toContainText(short[other]);
				}
			}
		};
		const prev = inViewer(page, sel.stepPrev);
		const next = inViewer(page, sel.stepNext);

		await openViewerInMode(page, "commits");
		// Nothing is selected on entry, and nothing is picked for the user: next
		// starts at the newest commit, previous has nowhere to go.
		await expect(subjectLabel(page)).toHaveText("Select a commit");
		await expect(inViewer(page, ".shell-empty-state")).toHaveText(
			"Select a commit to inspect it.",
		);
		await expect(prev).toBeDisabled();
		await expect(next).toBeEnabled();
		await page.keyboard.press(`${MOD}+,`);
		await expect(subjectLabel(page)).toHaveText("Select a commit");
		// A step before the refreshed list arrives would act on the old list.
		await openSubjectList(page);
		await expect(
			subjectOptions(page).filter({ hasText: "ac18 third" }),
		).toHaveCount(1);
		await closeSubjectList(page);
		await expect(subjectLabel(page)).toHaveText("Select a commit");
		await page.keyboard.press(`${MOD}+.`);
		await expectSelected("c3");

		await pickSubject(page, "ac18 third");
		await expectSelected("c3");
		await expect(inViewer(page, sel.stepCounter)).toBeVisible();
		await expect(subjectList(page)).toBeHidden();
		await expect(prev).toBeDisabled();
		await expect(next).toBeEnabled();

		await next.click();
		await expectSelected("c2");
		await expect(prev).toBeEnabled();

		await page.keyboard.press(`${MOD}+.`);
		await expectSelected("c1");
		await expect(next).toBeDisabled();
		await expect(prev).toBeEnabled();

		await prev.click();
		await expectSelected("c2");
		await expect(next).toBeEnabled();

		await page.keyboard.press(`${MOD}+,`);
		await expectSelected("c3");
		await expect(prev).toBeDisabled();

		await page.locator(`${sel.visiblePane} .xterm`).click();
		await expect.poll(() => activeElementIn(page, ".xterm")).toBe(true);
		await page.keyboard.press(`${MOD}+.`);
		await expectSelected("c2");
		await expect(subjectList(page)).toBeHidden();

		await inViewer(page, sel.modeTab("files")).click();
		await expect(inViewer(page, sel.modeTab("files"))).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(prev).toHaveCount(0);
		await expect(next).toHaveCount(0);
		await expect(inViewer(page, sel.stepCounter)).toHaveCount(0);
	});

	test("AC19: the commit dropdown is capped, scrolls inside, opens on the current row and keeps rows and caption in place", async () => {
		test.setTimeout(240_000);
		const root = mainRepoPath();
		const shas = makeCommitChain(
			root,
			Array.from(
				{ length: 60 },
				(_, i) => `ac19 commit ${String(i + 1).padStart(2, "0")}`,
			),
		);

		await openViewerInMode(page, "commits");
		await pickSubject(page, "ac19 commit 15");
		await expect(subjectLabel(page)).toContainText(shortSha(root, shas[14]!));

		await openSubjectList(page);
		const list = subjectList(page);
		await expect(subjectOptions(page)).toHaveCount(60);
		const measure = () =>
			list.evaluate(
				(el, selectors) => {
					const box = el.getBoundingClientRect();
					const rows = [...el.querySelectorAll(selectors.option)];
					const current = el
						.querySelector(selectors.current)
						?.getBoundingClientRect();
					return {
						clientHeight: el.clientHeight,
						scrollHeight: el.scrollHeight,
						rowHeight: rows[0]!.getBoundingClientRect().height,
						rowsPastRightEdge: rows.filter(
							(row) => row.getBoundingClientRect().right > box.right + 0.5,
						).length,
						currentInBox:
							!!current &&
							current.top >= box.top - 0.5 &&
							current.bottom <= box.bottom + 0.5,
					};
				},
				{ option: sel.option, current: sel.currentOption },
			);

		await expect.poll(async () => (await measure()).currentInBox).toBe(true);
		const size = await measure();
		expect(size.clientHeight).toBeLessThanOrEqual(14 * size.rowHeight + 2);
		expect(size.scrollHeight).toBeGreaterThan(size.clientHeight);
		expect(size.rowsPastRightEdge).toBe(0);

		const caption = inViewer(page, sel.subjectCaption);
		await expect(caption).toBeVisible();
		const captionBox = await caption.boundingBox();
		await list.evaluate((el) => {
			el.scrollTop = 0;
		});
		await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(0);
		expect(await caption.boundingBox()).toEqual(captionBox);
		await list.evaluate((el) => {
			el.scrollTop = el.scrollHeight;
		});
		await expect
			.poll(() => list.evaluate((el) => el.scrollTop))
			.toBeGreaterThan(0);
		expect(await caption.boundingBox()).toEqual(captionBox);
	});

	test("AC19: a long path keeps its file name inside the header label and a long commit subject keeps its start", async () => {
		test.setTimeout(240_000);
		const root = mainRepoPath();
		const fileName = "deeply-nested-component-name.tsx";
		const deepPath = `src/a/very/long/path/with/many/nested/segments/to/overflow/the/header/${fileName}`;
		mkdirSync(join(root, dirname(deepPath)), { recursive: true });
		writeFileSync(join(root, deepPath), "export const deep = 1;\n");
		await writeCompanionSettings(page, { splitRatio: 0.3 });

		const label = `${sel.viewer} ${sel.subject}`;
		const expectInsideLabel = async (text: string) => {
			const measured = await textRangeInBox(page, label, text);
			expect(measured.found, `${text} is in the label`).toBe(true);
			expect(measured.clipped).toBe(true);
			expect(measured.range.left).toBeGreaterThanOrEqual(
				measured.box.left - 0.5,
			);
			expect(measured.range.right).toBeLessThanOrEqual(
				measured.box.right + 0.5,
			);
		};

		await openViewerInMode(page, "changes");
		await expect.poll(() => viewerRatio(page)).toBeCloseTo(0.3, 1);
		await pickSubject(page, fileName);
		await expect(subjectLabel(page)).toContainText(fileName);
		await expectInsideLabel(fileName);

		const longSubject = `ZQlong ${"a commit subject wider than the header ".repeat(8)}`;
		makeCommitChain(root, ["ac19 base", longSubject.trim()]);
		await inViewer(page, sel.modeTab("commits")).click();
		await inViewer(page, sel.refresh).click();
		await pickSubject(page, "ZQlong");
		await expect(subjectLabel(page)).toContainText("ZQlong");
		await expectInsideLabel("ZQlong");
	});

	// Spec section 3: two header rows, then the body. Child centres, not tops:
	// controls of different heights are centred in their row.
	const headerLines = () =>
		page.evaluate((viewerSelector) => {
			const header = document.querySelector(
				`${viewerSelector} .shell-viewer-header`,
			)!;
			const headerBox = header.getBoundingClientRect();
			const rows = [
				...header.querySelectorAll<HTMLElement>(".shell-viewer-header__row"),
			].map((row) => {
				const rowBox = row.getBoundingClientRect();
				const children = [...row.children]
					.map((child) => child.getBoundingClientRect())
					.filter((box) => box.width > 0);
				const centres = children.map((box) => box.top + box.height / 2);
				return {
					height: rowBox.height,
					tallest: Math.max(...children.map((box) => box.height)),
					centreSpread: Math.max(...centres) - Math.min(...centres),
					overflowRight:
						Math.max(...children.map((box) => box.right)) - headerBox.right,
					overflowLeft:
						headerBox.left - Math.min(...children.map((box) => box.left)),
					scrolls: row.scrollWidth > row.clientWidth + 1,
				};
			});
			return { rows, headerHeight: headerBox.height };
		}, sel.viewer);

	async function expectTwoOneLineRows(where: string) {
		const { rows, headerHeight } = await headerLines();
		expect(rows, where).toHaveLength(2);
		for (const row of rows) {
			expect(row.centreSpread, `${where}: one line`).toBeLessThanOrEqual(2);
			// One line of controls plus the row's padding and its separator.
			expect(row.height, `${where}: row height`).toBeLessThanOrEqual(
				row.tallest + 13,
			);
			expect(row.overflowRight, `${where}: right edge`).toBeLessThanOrEqual(
				0.5,
			);
			expect(row.overflowLeft, `${where}: left edge`).toBeLessThanOrEqual(0.5);
			expect(row.scrolls, `${where}: nothing clipped`).toBe(false);
		}
		expect(headerHeight, `${where}: header height`).toBeCloseTo(
			rows[0]!.height + rows[1]!.height,
			0,
		);
	}

	test("the header is two one-line rows in Changes at the default split, the narrowest split and Full", async () => {
		test.setTimeout(240_000);
		writeFileSync(
			join(mainRepoPath(), "src", "index.ts"),
			'export const hello = "header-lines";\n',
		);
		appendFileSync(join(mainRepoPath(), "README.md"), "\nheader-lines\n");
		// Spec section 3 row content: the viewed count, the step position and the
		// way to choose Side by side stay visible at every width.
		const expectRowContent = async (where: string, inFull: boolean) => {
			await expect(
				inViewer(page, '[data-testid="viewer-progress"]'),
				`${where}: viewed count`,
			).toBeVisible();
			await expect(
				inViewer(page, '[data-testid="viewer-progress"]'),
				`${where}: viewed count title`,
			).toHaveAttribute("title", /\d+\/\d+ viewed/);
			await expect(
				inViewer(page, sel.stepCounter),
				`${where}: step position`,
			).toBeVisible();
			await expect(
				inViewer(page, sel.diffSide),
				`${where}: Side by side`,
			).toBeVisible();
			if (inFull) {
				await expect(
					inViewer(page, sel.diffUnified),
					`${where}: Unified`,
				).toBeVisible();
			}
		};
		await setWorkAreaWidth(app, page, WIDE_WORK_AREA);
		await openViewerInMode(page, "changes");
		await pickSubject(page, "src/index.ts");
		await expectPresentation(page, "split");
		await expect(viewedButton(page)).toBeVisible();
		await expectTwoOneLineRows("changes, default split");
		await expectRowContent("default split", false);
		await expect(subjectLabel(page)).toContainText("index.ts");

		// The smallest work area that still splits, with the divider at its minimum.
		await setWorkAreaWidth(app, page, 880);
		await writeCompanionSettings(page, { splitRatio: 0.3 });
		await expect.poll(() => viewerRatio(page)).toBeCloseTo(0.3, 1);
		await expectPresentation(page, "split");
		await expectTwoOneLineRows("changes, narrowest split");
		await expectRowContent("narrowest split", false);
		await expect(subjectLabel(page)).toContainText("index.ts");
		await expect(inViewer(page, sel.modeTab("changes"))).toBeVisible();
		await expect(inViewer(page, sel.railToggle)).toBeVisible();
		await expect(closeButton(page)).toBeVisible();

		// Outside Changes nothing else shows the changed count, so the tab keeps it.
		const changesTabCount = inViewer(
			page,
			`${sel.modeTab("changes")} .shell-viewer-header__count`,
		);
		await inViewer(page, sel.modeTab("commits")).click();
		await expectTwoOneLineRows("commits, narrowest split");
		await expect(
			changesTabCount,
			"commits, narrowest split: Changes tab count",
		).toBeVisible();
		await inViewer(page, sel.modeTab("files")).click();
		await expectTwoOneLineRows("files, narrowest split");
		await expect(
			changesTabCount,
			"files, narrowest split: Changes tab count",
		).toBeVisible();

		await setWorkAreaWidth(app, page, WIDE_WORK_AREA);
		await writeCompanionSettings(page, { splitRatio: 0.5 });
		await inViewer(page, sel.modeTab("changes")).click();
		await fullToggle(page).click();
		await expectPresentation(page, "full");
		await expectTwoOneLineRows("changes, full");
		await expectRowContent("full", true);
		await fullToggle(page).click();
		await expectPresentation(page, "split");

		// A window so narrow that the viewer is forced to Full and its header is
		// as narrow as the narrowest split.
		await setWorkAreaWidth(app, page, 440);
		await expectPresentation(page, "forced-full");
		await expectTwoOneLineRows("changes, forced full 440");
		await expectRowContent("forced full 440", true);
		await setWorkAreaWidth(app, page, NARROW_WORK_AREA);
		await expectPresentation(page, "forced-full");
		await expectTwoOneLineRows("changes, forced full 700");
		await expectRowContent("forced full 700", true);
		await setWorkAreaWidth(app, page, WIDE_WORK_AREA);
	});

	test("choosing a picker row keeps focus in the viewer, so the terminal stays dimmed", async () => {
		test.setTimeout(180_000);
		writeFileSync(
			join(mainRepoPath(), "src", "index.ts"),
			'export const hello = "focus-after-pick";\n',
		);
		await useLayout(page, "1", 1);
		await openViewerInMode(page, "changes");
		await expectPresentation(page, "split");

		const dimOpacity = () =>
			page.evaluate(
				(dimSelector) =>
					Number.parseFloat(
						getComputedStyle(document.querySelector(dimSelector)!).opacity,
					),
				sel.dim,
			);
		const dimToken = () =>
			page.evaluate(() =>
				Number.parseFloat(
					getComputedStyle(document.documentElement).getPropertyValue(
						"--viewer-dim-opacity",
					),
				),
			);
		// A mid-fade value (the fade is 120ms) must not pass: wait for the token
		// value, then confirm it holds past the transition time.
		const expectDimHeld = async () => {
			const token = await dimToken();
			expect(token).toBeGreaterThan(0);
			await expect.poll(dimOpacity).toBeCloseTo(token, 2);
			await page.waitForTimeout(400);
			expect(await dimOpacity()).toBeCloseTo(token, 2);
		};

		await openSubjectList(page);
		await subjectOptions(page)
			.filter({ hasText: "src/index.ts" })
			.first()
			.click();
		await expect(subjectList(page)).toBeHidden();
		expect(await activeElementIn(page, sel.viewer)).toBe(true);
		await expectDimHeld();

		await openSubjectList(page);
		await page.keyboard.press("Escape");
		await expect(subjectList(page)).toBeHidden();
		await expectPresentation(page, "split");
		expect(await activeElementIn(page, sel.viewer)).toBe(true);
		await expectDimHeld();
	});

	test("AC20: an inline comment is added on a unified diff and is still there after the viewer is closed and reopened", async () => {
		test.setTimeout(180_000);
		writeFileSync(
			join(mainRepoPath(), "src", "index.ts"),
			'export const hello = "ac20";\n',
		);
		const commentText = "ac20 unified diff comment";
		const thread = () =>
			inViewer(page, ".shell-inline-thread__body").filter({
				hasText: commentText,
			});

		await openViewerInMode(page, "changes");
		await pickSubject(page, "src/index.ts");
		await expect(modifiedPane()).toBeVisible();
		await expect(inlineDiff()).toBeHidden();

		const firstLine = inViewer(
			page,
			".modified-in-monaco-diff-editor .view-lines:not(.line-delete) .view-line",
		).first();
		await expect(firstLine).toBeVisible();
		const box = (await firstLine.boundingBox())!;
		await page.mouse.click(box.x + 60, box.y + box.height / 2);
		await page.mouse.move(box.x - 10, box.y + box.height / 2);
		const glyph = page.locator(".shell-review-plus-decoration").first();
		if (await glyph.isVisible().catch(() => false)) {
			await glyph.click();
		} else {
			await page.keyboard.press("Meta+Shift+A");
		}
		const draft = inViewer(page, '.shell-inline-thread[data-draft="true"]');
		await expect(draft).toBeVisible();
		await draft.locator(".shell-inline-thread__textarea").fill(commentText);
		// Monaco's view-lines overlay intercepts pointer events over the zone.
		await draft.getByRole("button", { name: "Save" }).dispatchEvent("click");
		await expect(thread()).toBeVisible();

		await page.keyboard.press(`${MOD}+j`);
		await expect(viewerLocator(page)).toHaveCount(0);
		await openViewer(page);
		await expect(inlineDiff()).toBeHidden();
		await expect(thread()).toBeVisible();
	});

	for (const theme of THEMES) {
		test(`AC21 [${theme}]: each mode tab shows a visible icon`, async () => {
			test.setTimeout(120_000);
			await setTheme(page, theme);
			await openViewer(page);
			for (const mode of ["files", "changes", "commits"] as const) {
				const icon = inViewer(page, sel.modeTab(mode))
					.locator(sel.icon)
					.first();
				await expect(icon).toBeVisible();
				const drawn = await icon.evaluate((el) => {
					const rect = el.getBoundingClientRect();
					return {
						width: rect.width,
						height: rect.height,
						glyph: getComputedStyle(el, "::before").content,
					};
				});
				expect(drawn.width, `${mode} icon width`).toBeGreaterThan(0);
				expect(drawn.height, `${mode} icon height`).toBeGreaterThan(0);
				expect(drawn.glyph, `${mode} icon glyph`).not.toMatch(
					/^(none|normal|"")$/,
				);
			}
		});
	}

	test("AC22: a clean worktree shows Working tree is clean", async () => {
		test.setTimeout(120_000);
		await openViewerInMode(page, "changes");
		await expect(viewerState(page)).toContainText("Working tree is clean");
		await expect(viewerState(page)).not.toContainText("master");
	});

	test("AC22: a file reverted on disk shows No changes in this file, the other file stays listed, and Show the file opens Files", async () => {
		test.setTimeout(180_000);
		const root = mainRepoPath();
		writeFileSync(join(root, "README.md"), "# Test Repo\n\nac22 edit\n");
		writeFileSync(
			join(root, "src", "index.ts"),
			'export const hello = "ac22";\n',
		);

		await openViewerInMode(page, "changes");
		await pickSubject(page, "README.md");
		await expect(subjectLabel(page)).toContainText("README.md");
		await expect(inViewer(page, sel.diffEditor)).toContainText("ac22 edit");

		git(root, "checkout", "--", "README.md");
		await inViewer(page, sel.refresh).click();
		const state = viewerState(page);
		await expect(state).toContainText("No changes in this file");
		await expect(state).toContainText("README.md");
		await expect(state).toContainText("HEAD");
		await expect(state).not.toContainText("master");

		await openSubjectList(page);
		await expect(subjectOptions(page)).toHaveCount(1);
		await expect(
			subjectOptions(page).filter({ hasText: "src/index.ts" }),
		).toHaveCount(1);
		await closeSubjectList(page);

		await state.getByRole("button", { name: "Show the file" }).click();
		await expect(inViewer(page, sel.modeTab("files"))).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(subjectLabel(page)).toContainText("README.md");
		await expect(inViewer(page, ".shell-md-preview")).toContainText(
			"Test Repo",
		);
	});

	const PNG_1X1 = Buffer.from(
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
		"base64",
	);
	const deletedKinds = [
		{ ext: "txt", content: "text that will be deleted\n" },
		{ ext: "md", content: "# Deleted note\n" },
		{ ext: "png", content: PNG_1X1 },
	];

	for (const kind of deletedKinds) {
		test(`AC22: a restored session whose .${kind.ext} file was deleted shows File not found with working Search files and Close`, async () => {
			test.setTimeout(240_000);
			const root = mainRepoPath();
			const name = `gone-file.${kind.ext}`;
			writeFileSync(join(root, name), kind.content);
			git(root, "add", name);
			git(root, "commit", "-q", "-m", `ac22 add ${name}`);

			await openViewerInMode(page, "files");
			if (!(await inViewer(page, sel.rail).isVisible())) {
				await inViewer(page, sel.railToggle).click();
			}
			// The pane keeps its last sub-mode per session, so an earlier test that
			// used the symbol search leaves it on Symbols, where there is no tree.
			await inViewer(page, '[data-testid="files-pane-mode-files"]').click();
			const row = inViewer(page, ".shell-list__item--tree").filter({
				hasText: new RegExp(`^${name.replace(".", "\\.")}`),
			});
			await expect(row).toBeVisible({ timeout: 15_000 });
			await row.click();
			await expect(subjectLabel(page)).toContainText(name);
			await expect
				.poll(() => persistedSession(userDataDir, mainId()))
				.toMatchObject({
					selectedFilePath: name,
					reviewMode: "files",
					viewerOpen: true,
				});

			adopt(
				await restartCompanionApp(launched, launchOpts(), () =>
					rmSync(join(root, name)),
				),
			);
			await selectSession(page, mainSessionButton(page));
			await expect(viewerLocator(page)).toBeVisible({ timeout: 20_000 });
			const state = viewerState(page);
			await expect(state).toContainText("File not found", { timeout: 15_000 });
			await expect(state).toContainText(name);

			await state.getByRole("button", { name: "Search files ⌘P" }).click();
			await expect(page.getByTestId("files-overlay")).toBeVisible();
			await page.keyboard.press("Escape");
			await expect(page.getByTestId("files-overlay")).toHaveCount(0);
			await expect(viewerLocator(page)).toBeVisible();
			await expect(state).toContainText("File not found");

			await state.getByRole("button", { name: "Close", exact: true }).click();
			await expect(viewerLocator(page)).toHaveCount(0);
		});
	}

	test("dirty gate on symbol pick: the prompt appears when a symbol in another file is picked over unsaved text, and Cancel keeps both", async () => {
		test.setTimeout(240_000);
		const cortex = await launchCortexApp();
		try {
			const cp = cortex.page;
			const nav = cp.getByRole("navigation", { name: "Worktree sessions" });
			await nav.getByRole("button", { name: /feature-a/i }).click();
			await cp.keyboard.press(`${MOD}+j`);
			await expect(cp.locator(sel.viewer)).toBeVisible();
			await cp.waitForFunction(() =>
				Boolean(
					(window as unknown as { __codeNavTestRef?: object }).__codeNavTestRef,
				),
			);
			await cp.evaluate(async () => {
				const w = window as unknown as {
					__codeNavTestRef: { workspaceId: string; worktreeId: string };
					__codeNavTestRouter: {
						navigate(t: unknown): Promise<void>;
					};
				};
				await w.__codeNavTestRouter.navigate({
					source: "palette",
					...w.__codeNavTestRef,
					file: "src/index.ts",
					line: 1,
				});
			});
			const editor = cp.getByTestId("inline-editor");
			await expect(editor).toBeVisible({ timeout: 15_000 });
			await expect(cp.locator(`${sel.viewer} ${sel.subject}`)).toContainText(
				"src/index.ts",
			);
			const prompt = cp.getByRole("heading", { name: /unsaved changes/i });
			const bufferText = () =>
				cp.evaluate(
					() =>
						(
							window as unknown as {
								__codeNavTestInlineEditor?: {
									getModel(): { getValue(): string } | null;
								};
							}
						).__codeNavTestInlineEditor
							?.getModel()
							?.getValue() ?? "",
				);
			await expect.poll(bufferText).toContain("parseConfig");

			// ⌘T in a focused terminal is New terminal, so move focus into the
			// viewer first, as a user would by clicking its header.
			await cp
				.locator(`${sel.viewer} ${sel.viewerHeader}`)
				.click({ position: { x: 24, y: 2 } });
			await cp.keyboard.press(`${MOD}+t`);
			const search = cp.getByTestId("symbol-search-input");
			await expect(search).toBeFocused({ timeout: 10_000 });
			await expect(prompt).toHaveCount(0);
			const searchBox = (await search.boundingBox())!;
			const editorBox = (await editor.boundingBox())!;
			expect(
				searchBox.x + searchBox.width <= editorBox.x + 1 ||
					editorBox.x + editorBox.width <= searchBox.x + 1,
				"the symbol search sits beside the editor",
			).toBe(true);

			await editor.locator(".monaco-editor .view-lines").first().click();
			await cp.keyboard.type("DIRTYTEXT");
			await expect(cp.getByTestId("editor-dirty-bar")).toBeVisible();
			await expect(prompt).toHaveCount(0);
			await expect.poll(bufferText).toContain("DIRTYTEXT");

			await search.click();
			await cp.keyboard.type("pars");
			await cp
				.getByRole("option")
				.filter({ hasText: "parseConfig" })
				.first()
				.click();
			await expect(prompt).toBeVisible({ timeout: 10_000 });

			await cp.getByRole("button", { name: "Cancel" }).click();
			await expect(prompt).toHaveCount(0);
			await expect(cp.locator(`${sel.viewer} ${sel.subject}`)).toContainText(
				"src/index.ts",
			);
			await expect.poll(bufferText).toContain("DIRTYTEXT");
			await expect(cp.getByTestId("editor-dirty-bar")).toBeVisible();
		} finally {
			await cortex.close();
		}
	});
});

// ---------------------------------------------------------------------------
// Slice 3: terminal path links. Written before the link provider exists:
// every test below fails until Tasks 19-21.
// ---------------------------------------------------------------------------

test.describe("terminal path links (slice 3)", () => {
	const HINT = "⌘-click to open";
	const FIRST_STEP = { timeout: 5_000 };
	const root = () => repo.repoPath;
	let linkBaseSha: string;
	let printCount = 0;

	test.beforeAll(() => {
		linkBaseSha = git(root(), "rev-parse", "HEAD");
		const exclude = join(root(), ".git", "info", "exclude");
		if (!readFileSync(exclude, "utf8").includes(".worktrees/")) {
			appendFileSync(exclude, "\n.worktrees/\n");
		}
	});

	// Files are committed (or not) per test; every test starts from the one commit
	// the fixture was created with.
	test.beforeEach(async () => {
		resetRepo(root(), linkBaseSha);
		await writeCompanionSettings(page, { railPinned: false, splitRatio: 0.5 });
		await expect
			.poll(() => persistedCompanionSettings(userDataDir))
			.toMatchObject({ railPinned: false, splitRatio: 0.5 });
	});

	test.afterEach(async () => {
		// Unsaved editor text or an open prompt would gate the next test's file switch.
		try {
			const prompt = page.getByRole("heading", { name: /unsaved changes/i });
			if (await prompt.isVisible()) {
				await page.getByRole("button", { name: "Cancel" }).click();
			}
			const bar = page.getByTestId("editor-dirty-bar");
			if (await bar.isVisible()) {
				await bar.getByRole("button", { name: /discard/i }).click();
			}
		} catch {
			// A failed test may leave no page to clean; the next test restarts the app.
		}
		resetRepo(root(), linkBaseSha);
	});

	function commitFiles(files: Record<string, string | Buffer>): void {
		for (const [rel, content] of Object.entries(files)) {
			mkdirSync(dirname(join(root(), rel)), { recursive: true });
			writeFileSync(join(root(), rel), content);
		}
		git(root(), "add", "--", ...Object.keys(files));
		git(root(), "commit", "-q", "-m", "link fixtures");
	}

	const numbered = (prefix: string, count: number) =>
		Array.from(
			{ length: count },
			(_, i) => `export const ${prefix}${i + 1} = ${i + 1};`,
		).join("\n") + "\n";

	// Line 58 is a heading far below the first screen; line 57 is blank.
	function readmeWithFarHeading(): string {
		const lines = ["# Test Repo"];
		for (let n = 2; n <= 57; n++) {
			// Wrapped text makes each paragraph tall: the heading on line 58 must sit
			// below the first screen even in a window of 1300px or more.
			lines.push(
				n % 2 === 0
					? `filler paragraph ${n} ${"lorem ipsum dolor ".repeat(40)}`
					: "",
			);
		}
		lines.push("## Far heading", "", "closing paragraph");
		return lines.join("\n") + "\n";
	}

	async function linkTerminal(): Promise<string> {
		if ((await page.locator(sel.visiblePane).count()) !== 1) {
			await useLayout(page, "1", 1);
		}
		return visibleTerminalSessionId(page);
	}

	// The command line shows each token with `""` after its first character, so
	// the printed text appears on screen only once, as output: a cell search or a
	// hover then cannot land on the echoed command.
	async function printLines(id: string, lines: string[]): Promise<void> {
		const shown = (line: string) =>
			line
				.split(" ")
				.map((token) =>
					token.length > 1 ? `${token[0]}""${token.slice(1)}` : token,
				)
				.join(" ");
		// keyboard.type delivers a character that is not on a US keyboard as a bare
		// input event, which xterm drops (the line then prints "caf.ts"), so such a
		// line is typed as UTF-8 octal escapes, which bash 3.2 and zsh both expand;
		// the command line then shows the escapes, not the printed text.
		const isNonAscii = (ch: string) => ch.charCodeAt(0) > 0x7f;
		const octal = (ch: string) =>
			[...new TextEncoder().encode(ch)]
				.map((byte) => `\\${byte.toString(8).padStart(3, "0")}`)
				.join("");
		const echoCommand = (line: string) =>
			[...line].some(isNonAscii)
				? `echo $'${[...line].map((ch) => (isNonAscii(ch) ? octal(ch) : ch)).join("")}'`
				: `echo "${shown(line)}"`;
		const sentinel = `READY-${"x".repeat(++printCount)}`;
		await page.locator(`${sel.visiblePane} .xterm`).click();
		await page.keyboard.type(
			`clear; ${lines.map(echoCommand).join("; ")}; echo ${sentinel}\n`,
		);
		await expectLine(page, id, sentinel);
	}

	const terminalElement = () => page.locator(`${sel.visiblePane} .xterm`);

	async function expectLinkAt(id: string, text: string, timeout = 5_000) {
		await hoverTerminalText(page, id, text);
		await expect
			.poll(() => terminalUnderlineAt(page, id, text), {
				message: `"${text}" shows a link underline`,
				timeout,
			})
			.toBe(true);
		await expect(terminalElement()).toHaveAttribute("title", HINT, { timeout });
	}

	type SentCandidate = { kind: string; value: string };

	async function candidatesSince(before: number): Promise<SentCandidate[]> {
		return (await linkRequests(page)).slice(before).flat() as SentCandidate[];
	}

	// The candidate the renderer sends for a token inside the worktree (plan
	// decision 17 and the classifyCandidate table): a leading `./` is dropped, and
	// a token with a separator is a path, any other a name. Matching kind as well
	// as value keeps `./leak.txt` (path) and `leak.txt` (name) apart.
	function sentFor(token: string): SentCandidate {
		const value = token.startsWith("./") ? token.slice(2) : token;
		// The kind follows the token as written: `./leak.txt` has a separator, so
		// it is a path (the brief's table: "./README.md" is path README.md) even
		// though its value has none left after the `./` is dropped.
		return { kind: token.includes("/") ? "path" : "name", value };
	}

	// What must never reach main for a path outside the worktree: the path with
	// its leading `/` and `../` steps removed, so neither the written form nor a
	// re-rooted `etc/hosts` can be sent.
	const outsideCore = (token: string) => token.replace(/^(\/|\.\.\/)+/, "");

	// terminalUnderlineAt is false for "no link" and for "text not found", so the
	// text is proven on screen first.
	// `sent` says whether the hover must send a candidate that main then rejects
	// (wait for that request, so a slow answer cannot be mistaken for "no link")
	// or must send nothing at all. hoverTerminalText overshoots across other rows
	// and each entry onto a candidate sends a fresh request (decision 12), so both
	// modes look for the hovered token's own candidate, never at request counts.
	async function expectNoLinkAt(
		id: string,
		text: string,
		sent: "answered-no" | "never-sent" = "answered-no",
	) {
		expect(await cellPoint(page, id, text), `"${text}" is on screen`).not.toBe(
			null,
		);
		// Words of one line share an answer for 2s; past that, this hover has to
		// ask for itself.
		if (sent === "answered-no") await page.waitForTimeout(2_100);
		const before = (await linkRequests(page)).length;
		await hoverTerminalText(page, id, text);
		if (sent === "answered-no") {
			await expect
				.poll(() => candidatesSince(before), {
					message: `hovering "${text}" sends its own verification request`,
					timeout: 5_000,
				})
				.toContainEqual(sentFor(text));
			await page.waitForTimeout(400);
		} else {
			await page.waitForTimeout(700);
			const values = (await candidatesSince(before)).map((c) => c.value);
			expect(values.join("\n"), `"${text}" is never sent`).not.toContain(
				outsideCore(text),
			);
		}
		expect(await terminalUnderlineAt(page, id, text)).toBe(false);
		await expect(terminalElement()).not.toHaveAttribute("title", HINT);
	}

	async function openFileViaOverlay(path: string): Promise<void> {
		await page.getByRole("button", { name: /open files/i }).click();
		await expect(page.getByTestId("files-overlay")).toBeVisible();
		await page.getByTestId("files-overlay-search").fill(path);
		await expect(
			page
				.locator(".shell-files-overlay__row-basename")
				.filter({ hasText: path.split("/").pop()! })
				.first(),
		).toBeVisible({ timeout: 15_000 });
		await page.keyboard.press("Enter");
		await expect(viewerLocator(page)).toBeVisible();
		await expect(subjectLabel(page)).toContainText(path);
		await expect(inViewer(page, sel.modeTab("files"))).toHaveAttribute(
			"aria-selected",
			"true",
		);
	}

	async function expectOpenedSplit() {
		await expect(workAreaLocator(page)).toHaveAttribute(
			"data-presentation",
			"split",
			FIRST_STEP,
		);
	}

	async function expectChangesOn(path: string, marker: string) {
		await expectOpenedSplit();
		await expect(inViewer(page, sel.modeTab("changes"))).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(subjectLabel(page)).toContainText(path);
		await expect(inViewer(page, sel.diffEditor)).toContainText(marker);
	}

	async function expectFilesOn(path: string) {
		await expectOpenedSplit();
		await expect(inViewer(page, sel.modeTab("files"))).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(subjectLabel(page)).toContainText(path);
	}

	const editorLine = (line: number) =>
		page.evaluate((n) => {
			const editor = (
				window as unknown as {
					__codeNavTestInlineEditor?: {
						getVisibleRanges(): Array<{
							startLineNumber: number;
							endLineNumber: number;
						}>;
						getModel(): { getLineContent(n: number): string } | null;
					};
				}
			).__codeNavTestInlineEditor;
			const model = editor?.getModel();
			if (!editor || !model) return null;
			return {
				visible: editor
					.getVisibleRanges()
					.some((r) => r.startLineNumber <= n && n <= r.endLineNumber),
				text: model.getLineContent(n),
			};
		}, line);

	async function expectEditorShowsLine(line: number, marker: string) {
		await expect
			.poll(
				async () => (await editorLine(line)) ?? { visible: false, text: "" },
			)
			.toEqual({ visible: true, text: expect.stringContaining(marker) });
	}

	// Whether the heading is inside the part of the preview the user can see.
	const headingVisibleInPreview = (heading: string) =>
		page.evaluate((text) => {
			const preview = document.querySelector(
				'[data-testid="review-expanded-portal"] .shell-md-preview',
			);
			const el = [...(preview?.querySelectorAll("h1, h2, h3") ?? [])].find(
				(h) => h.textContent?.includes(text),
			);
			if (!preview || !el) return false;
			const box = el.getBoundingClientRect();
			const bounds = [
				preview,
				preview.closest(".shell-review-expanded-portal__body"),
			]
				.filter((b): b is Element => b !== null)
				.map((b) => b.getBoundingClientRect());
			const top = Math.max(0, ...bounds.map((b) => b.top));
			const bottom = Math.min(
				window.innerHeight,
				...bounds.map((b) => b.bottom),
			);
			return box.top >= top - 1 && box.bottom <= bottom + 1;
		}, heading);

	const focusInTerminal = () => activeElementIn(page, ".xterm");

	async function typeIntoEditor(text: string) {
		await inViewer(page, ".monaco-editor .view-lines").first().click();
		await page.keyboard.type(text);
		await expect(page.getByTestId("editor-dirty-bar")).toBeVisible();
	}

	const unsavedPrompt = () =>
		page.getByRole("heading", { name: /unsaved changes/i });

	test("AC23: a path inside a printed line links on hover and path-shaped prose does not", async () => {
		test.setTimeout(120_000);
		commitFiles({ "src/app.ts": "export const app = 1;\n" });
		const id = await linkTerminal();
		await printLines(id, ["see src/app.ts and/or nothing"]);

		await expectLinkAt(id, "src/app.ts");
		await expectNoLinkAt(id, "and/or");
	});

	test("a path inside a tool call, with a line range, and in a compiler position all link, and ⌘-click opens the wrapped one", async () => {
		test.setTimeout(120_000);
		commitFiles({
			"src/wrapped.ts": "export const wrapped = 1;\n",
			"src/ranged.ts": "export const ranged = 1;\n",
			"src/tsc.ts": "export const tsc = 1;\n",
		});
		const id = await linkTerminal();
		await printLines(id, [
			"Update(src/wrapped.ts)",
			"see src/ranged.ts:1-2",
			"src/tsc.ts(1,5): error TS2322",
		]);

		await expectLinkAt(id, "src/wrapped.ts");
		await expectLinkAt(id, "src/ranged.ts");
		await expectLinkAt(id, "src/tsc.ts");
		await modClickTerminalText(page, id, "src/wrapped.ts");
		await expectFilesOn("src/wrapped.ts");
	});

	test("AC23: Makefile, 42 and café.ts link by bare name and ⌘-click on café.ts opens it", async () => {
		test.setTimeout(120_000);
		commitFiles({
			Makefile: "all:\n",
			"42": "forty-two\n",
			"café.ts": "export const cafe = 1;\n",
		});
		const id = await linkTerminal();
		await printLines(id, ["Makefile", "42", "café.ts"]);

		await expectLinkAt(id, "Makefile");
		await expectLinkAt(id, "42");
		await expectLinkAt(id, "café.ts");
		await modClickTerminalText(page, id, "café.ts");
		await expectFilesOn("café.ts");
	});

	test("AC24: ⌘-click on a modified file's path opens Changes on that file", async () => {
		test.setTimeout(120_000);
		commitFiles({ "src/chg.ts": "export const chg = 1;\n" });
		writeFileSync(
			join(root(), "src", "chg.ts"),
			'export const chgMarker = "edited just now";\n',
		);
		const id = await linkTerminal();
		await printLines(id, ["src/chg.ts"]);

		await modClickTerminalText(page, id, "src/chg.ts");
		await expectChangesOn("src/chg.ts", "chgMarker");
	});

	test("AC24: ⌘-click on an unmodified file's path opens Files on that file", async () => {
		test.setTimeout(120_000);
		commitFiles({ "src/plain.ts": "export const plainMarker = 1;\n" });
		const id = await linkTerminal();
		await printLines(id, ["src/plain.ts"]);

		await modClickTerminalText(page, id, "src/plain.ts");
		await expectFilesOn("src/plain.ts");
		await expect(inViewer(page, '[data-testid="inline-editor"]')).toContainText(
			"plainMarker",
		);
	});

	test("AC24: ⌘-click on src/big.ts:58 opens Files with line 58 in the editor's visible range", async () => {
		test.setTimeout(120_000);
		commitFiles({ "src/big.ts": numbered("bigLine", 200) });
		const id = await linkTerminal();
		await printLines(id, ["src/big.ts:58"]);

		await modClickTerminalText(page, id, "src/big.ts:58");
		await expectFilesOn("src/big.ts");
		await expectEditorShowsLine(58, "bigLine58");
	});

	test("AC24: with src/small.ts shown in Files and focus in the terminal, ⌘-click on src/big.ts:58 reveals line 58 and keeps focus in the terminal", async () => {
		test.setTimeout(150_000);
		commitFiles({
			"src/small.ts": "export const smallMarker = 1;\n",
			"src/big.ts": numbered("bigLine", 200),
		});
		const id = await linkTerminal();
		await openFileViaOverlay("src/small.ts");
		await printLines(id, ["src/big.ts:58"]);
		expect(await focusInTerminal()).toBe(true);

		await modClickTerminalText(page, id, "src/big.ts:58");
		await expectFilesOn("src/big.ts");
		await expectEditorShowsLine(58, "bigLine58");
		expect(await focusInTerminal()).toBe(true);
	});

	test("AC24: a file staged and edited again (MM) opens Changes with its diff loaded", async () => {
		test.setTimeout(120_000);
		commitFiles({ "src/double.ts": "export const double = 0;\n" });
		writeFileSync(
			join(root(), "src", "double.ts"),
			"export const double = 1;\n",
		);
		git(root(), "add", "src/double.ts");
		writeFileSync(
			join(root(), "src", "double.ts"),
			"export const doubleFinal = 2;\n",
		);
		expect(git(root(), "status", "--porcelain=v1", "--", "src/double.ts")).toBe(
			"MM src/double.ts",
		);
		const id = await linkTerminal();
		await printLines(id, ["src/double.ts"]);

		await modClickTerminalText(page, id, "src/double.ts");
		await expectChangesOn("src/double.ts", "doubleFinal");
	});

	test("AC24: ⌘-click on unchanged README.md:58 keeps the preview and brings the heading into view; README.md alone returns to the top", async () => {
		test.setTimeout(180_000);
		commitFiles({ "README.md": readmeWithFarHeading() });
		const id = await linkTerminal();
		await printLines(id, ["README.md", "README.md:58"]);
		const preview = inViewer(page, ".shell-md-preview");
		const editorToggle = viewerLocator(page).getByRole("button", {
			name: "Edit source",
		});

		await modClickTerminalText(page, id, "README.md:58");
		await expectFilesOn("README.md");
		await expect(preview).toBeVisible();
		await expect(inViewer(page, ".monaco-editor")).toHaveCount(0);
		await expect.poll(() => headingVisibleInPreview("Far heading")).toBe(true);
		expect(await focusInTerminal()).toBe(true);

		await editorToggle.click();
		await expect(inViewer(page, ".monaco-editor").first()).toBeVisible();

		await modClickTerminalText(page, id, "README.md");
		await expect(preview).toBeVisible();
		await expect(inViewer(page, ".monaco-editor")).toHaveCount(0);
		await expect.poll(() => headingVisibleInPreview("Test Repo")).toBe(true);
		expect(await headingVisibleInPreview("Far heading")).toBe(false);

		await editorToggle.click();
		await expect(inViewer(page, ".monaco-editor").first()).toBeVisible();
		await modClickTerminalText(page, id, "README.md:58");
		await expect(preview).toBeVisible();
		await expect.poll(() => headingVisibleInPreview("Far heading")).toBe(true);
	});

	test("AC24: ⌘-click on README.md over unsaved editor text, then Cancel, keeps the editor view and the typed text", async () => {
		test.setTimeout(150_000);
		commitFiles({ "README.md": readmeWithFarHeading() });
		const id = await linkTerminal();
		await openFileViaOverlay("README.md");
		await viewerLocator(page)
			.getByRole("button", { name: "Edit source" })
			.click();
		await expect(inViewer(page, ".monaco-editor").first()).toBeVisible();
		await typeIntoEditor("TYPEDTEXT");
		await printLines(id, ["README.md"]);

		await modClickTerminalText(page, id, "README.md");
		await expect(unsavedPrompt()).toBeVisible(FIRST_STEP);
		await page.getByRole("button", { name: "Cancel" }).click();
		await expect(unsavedPrompt()).toHaveCount(0);
		await expect(inViewer(page, ".monaco-editor").first()).toBeVisible();
		await expect(inViewer(page, ".shell-md-preview")).toHaveCount(0);
		await expect(page.getByTestId("editor-dirty-bar")).toBeVisible();
		await expect(inViewer(page, ".monaco-editor")).toContainText("TYPEDTEXT");
	});

	test("closing over unsaved editor text asks first: ⌘J, Esc, Close and Esc in forced Full prompt, Cancel keeps the text, Discard closes", async () => {
		test.setTimeout(180_000);
		commitFiles({ "src/keep.ts": "export const keep = 1;\n" });
		await linkTerminal();
		await openFileViaOverlay("src/keep.ts");
		await typeIntoEditor("KEEPTEXT");
		const editorView = inViewer(page, ".monaco-editor .view-lines").first();

		const cancelKeepsEverything = async () => {
			await expect(unsavedPrompt()).toBeVisible(FIRST_STEP);
			await page.getByRole("button", { name: "Cancel" }).click();
			await expect(unsavedPrompt()).toHaveCount(0);
			await expect(viewerLocator(page)).toBeVisible();
			await expect(subjectLabel(page)).toContainText("src/keep.ts");
			await expect(page.getByTestId("editor-dirty-bar")).toBeVisible();
			await expect(inViewer(page, ".monaco-editor")).toContainText("KEEPTEXT");
		};

		await page.keyboard.press(`${MOD}+j`);
		await cancelKeepsEverything();

		await editorView.click();
		await page.keyboard.press("Escape");
		await cancelKeepsEverything();

		await closeButton(page).click();
		await cancelKeepsEverything();

		await setWorkAreaWidth(app, page, NARROW_WORK_AREA);
		await expectPresentation(page, "forced-full");
		await editorView.click();
		await page.keyboard.press("Escape");
		await cancelKeepsEverything();
		await expectPresentation(page, "forced-full");
		await setWorkAreaWidth(app, page, WIDE_WORK_AREA);
		await expectPresentation(page, "split");

		await page.keyboard.press(`${MOD}+j`);
		await expect(unsavedPrompt()).toBeVisible(FIRST_STEP);
		await page
			.getByRole("dialog")
			.getByRole("button", { name: "Discard" })
			.click();
		await expect(unsavedPrompt()).toHaveCount(0);
		await expect(viewerLocator(page)).toHaveCount(0);

		// The discarded text is gone, and a clean editor closes without a prompt.
		await page.keyboard.press(`${MOD}+j`);
		await expect(inViewer(page, ".monaco-editor")).toContainText("keep");
		await expect(inViewer(page, ".monaco-editor")).not.toContainText(
			"KEEPTEXT",
		);
		await page.keyboard.press(`${MOD}+j`);
		await expect(viewerLocator(page)).toHaveCount(0);
		await expect(unsavedPrompt()).toHaveCount(0);
	});

	test("AC24: a file appended on disk is opened in Changes with its diff at once, without waiting for the refresh", async () => {
		test.setTimeout(120_000);
		commitFiles({ "src/late.ts": "export const late = 1;\n" });
		const id = await linkTerminal();
		await printLines(id, ["src/late.ts:1"]);
		appendFileSync(
			join(root(), "src", "late.ts"),
			"export const lateAppended = 2;\n",
		);

		await modClickTerminalText(page, id, "src/late.ts:1");
		await expectChangesOn("src/late.ts", "lateAppended");
		await expect(inViewer(page, sel.diffModified)).toContainText(
			"lateAppended",
		);
	});

	test("AC24: a re-click on the file Changes shows, right after it changed again, reveals the new hunk", async () => {
		test.setTimeout(150_000);
		const lines = (edited: number[]) =>
			Array.from({ length: 200 }, (_, i) =>
				edited.includes(i + 1)
					? `export const hunkAt${i + 1} = "edited";`
					: `export const plain${i + 1} = ${i + 1};`,
			).join("\n") + "\n";
		commitFiles({ "src/again.ts": lines([]) });
		writeFileSync(join(root(), "src", "again.ts"), lines([10, 150]));
		const id = await linkTerminal();
		await printLines(id, ["src/again.ts:150", "src/again.ts:100"]);
		const modified = inViewer(
			page,
			`${sel.diffModified} .view-lines:not(.line-delete)`,
		);

		await modClickTerminalText(page, id, "src/again.ts:150");
		await expectChangesOn("src/again.ts", "hunkAt150");
		await expect(modified).not.toContainText("hunkAt10 ");

		writeFileSync(join(root(), "src", "again.ts"), lines([10, 100, 150]));
		await modClickTerminalText(page, id, "src/again.ts:100");
		await expect(modified).toContainText("hunkAt100", { timeout: 10_000 });
		await expect(modified).not.toContainText("hunkAt150");

		// Nothing changed since: the reveal must not wait for a recompute.
		await modClickTerminalText(page, id, "src/again.ts:150");
		await expect(modified).toContainText("hunkAt150", FIRST_STEP);
		await expect(modified).not.toContainText("hunkAt100");
	});

	test("AC25: a plain click on a verified path leaves the viewer closed", async () => {
		test.setTimeout(120_000);
		commitFiles({ "src/plain.ts": "export const plainMarker = 1;\n" });
		const id = await linkTerminal();
		await printLines(id, ["src/plain.ts"]);
		await expectLinkAt(id, "src/plain.ts");

		const point = (await cellPoint(page, id, "src/plain.ts"))!;
		await page.mouse.click(point.x, point.y);
		await page.waitForTimeout(1_000);
		await expect(viewerLocator(page)).toHaveCount(0);
		await expectPresentation(page, "closed");

		// The same point with the modifier opens it, so the wait above was long
		// enough for an open to have happened had the plain click caused one.
		await modClickTerminalText(page, id, "src/plain.ts");
		await expectOpenedSplit();
	});

	test("AC26: a file created after its path was printed links when the pointer re-enters the path on the same row", async () => {
		test.setTimeout(120_000);
		const id = await linkTerminal();
		await printLines(id, ["later/new.ts"]);
		await expectNoLinkAt(id, "later/new.ts");

		mkdirSync(join(root(), "later"), { recursive: true });
		writeFileSync(join(root(), "later", "new.ts"), "export const later = 1;\n");
		const point = (await cellPoint(page, id, "later/new.ts"))!;
		await page.mouse.move(point.x + 240, point.y);
		await page.mouse.move(point.x, point.y);

		await expect
			.poll(() => terminalUnderlineAt(page, id, "later/new.ts"), {
				message: "the new file's path shows a link on the same row",
				timeout: 5_000,
			})
			.toBe(true);
		await expect(terminalElement()).toHaveAttribute("title", HINT);
	});

	test("armed link colour: the verified link takes --info only while the modifier is held, and program-underlined text never does", async () => {
		test.setTimeout(120_000);
		commitFiles({
			"src/hue.ts": "export const hue = 1;\n",
			"src/rgb.ts": "export const rgb = 1;\n",
		});
		const id = await linkTerminal();
		await printLines(id, ["src/hue.ts"]);
		// `SGR""UL` prints SGRUL but is echoed with the quotes, so the text is on
		// screen once, as SGR-4 underlined output.
		await page.keyboard.type("printf '\\033[4m%s\\033[0m\\n' SGR\"\"UL\n");
		await expect
			.poll(() => cellPoint(page, id, "SGRUL"), { timeout: 5_000 })
			.not.toBe(null);
		// A 24-bit colour makes xterm write `color:` inline on the cells.
		await page.keyboard.type(
			"printf '\\033[38;2;200;100;50m%s\\033[0m\\n' s\"\"rc/rgb.ts\n",
		);
		await expect
			.poll(() => cellPoint(page, id, "src/rgb.ts"), { timeout: 5_000 })
			.not.toBe(null);

		const styleAt = (text: string) =>
			page.evaluate(
				({ sessionId, needle }) => {
					const point = (
						window as unknown as {
							__phingooTerminalRegistry: {
								cellPoint(
									id: string,
									text: string,
								): { x: number; y: number } | null;
							};
						}
					).__phingooTerminalRegistry.cellPoint(sessionId, needle);
					if (!point) return null;
					const pane = document.querySelector(
						`[data-terminal-session-id="${sessionId}"]`,
					);
					const span = document
						.elementsFromPoint(point.x, point.y)
						.find(
							(el) =>
								pane?.contains(el) &&
								el.parentElement?.parentElement?.matches(".xterm-rows"),
						);
					if (!span) return null;
					const style = getComputedStyle(span);
					return {
						color: style.color,
						decoration: style.textDecorationColor,
					};
				},
				{ sessionId: id, needle: text },
			);
		const colorAt = async (text: string) =>
			(await styleAt(text))?.color ?? null;
		// The faint underline the stylesheet asks for, resolved by the page for the
		// cell's own colour, so the comparison is between equal serialisations.
		const faintOf = (color: string) =>
			page.evaluate((textColor) => {
				const probe = document.createElement("span");
				probe.style.color = textColor;
				probe.style.textDecorationColor =
					"color-mix(in srgb, currentColor 45%, transparent)";
				document.body.appendChild(probe);
				const faint = getComputedStyle(probe).textDecorationColor;
				probe.remove();
				return faint;
			}, color);
		const expectFaintUnderline = async (text: string, color: string) => {
			const faint = await faintOf(color);
			expect(faint).not.toBe(color);
			await expect
				.poll(async () => (await styleAt(text))?.decoration, {
					message: `"${text}" has a faint underline on plain hover`,
					timeout: 5_000,
				})
				.toBe(faint);
		};
		const infoColor = () =>
			page.evaluate(() => {
				const probe = document.createElement("span");
				probe.style.color = "var(--info)";
				document.body.appendChild(probe);
				const color = getComputedStyle(probe).color;
				probe.remove();
				return color;
			});

		const linkPlain = await colorAt("src/hue.ts");
		const sgrPlain = await colorAt("SGRUL");
		const info = await infoColor();
		expect(linkPlain).not.toBe(null);
		expect(linkPlain).not.toBe(info);

		await expectLinkAt(id, "src/hue.ts");
		expect(await colorAt("src/hue.ts"), "plain hover keeps the colour").toBe(
			linkPlain,
		);
		await expectFaintUnderline("src/hue.ts", linkPlain!);

		await page.keyboard.down(MOD);
		try {
			await expect
				.poll(() => colorAt("src/hue.ts"), {
					message: "the armed link takes --info",
					timeout: 5_000,
				})
				.toBe(info);
			expect(await colorAt("SGRUL"), "program underline is untouched").toBe(
				sgrPlain,
			);
		} finally {
			await page.keyboard.up(MOD);
		}
		await expect
			.poll(() => colorAt("src/hue.ts"), { timeout: 5_000 })
			.toBe(linkPlain);
		await expectFaintUnderline("src/hue.ts", linkPlain!);

		const rgbPlain = await colorAt("src/rgb.ts");
		expect(rgbPlain).toBe("rgb(200, 100, 50)");
		await expectLinkAt(id, "src/rgb.ts");
		expect(await colorAt("src/rgb.ts")).toBe(rgbPlain);
		await expectFaintUnderline("src/rgb.ts", rgbPlain!);
		await page.keyboard.down(MOD);
		try {
			await expect
				.poll(() => colorAt("src/rgb.ts"), {
					message: "the armed link takes --info over its inline colour",
					timeout: 5_000,
				})
				.toBe(info);
		} finally {
			await page.keyboard.up(MOD);
		}
		await expect
			.poll(() => colorAt("src/rgb.ts"), { timeout: 5_000 })
			.toBe(rgbPlain);
	});

	test("AC27: a bare name links only when it is unique, ./ names the root file, a root-level ignored file links and an ignored directory's does not", async () => {
		test.setTimeout(150_000);
		commitFiles({
			"README.md": "# Test Repo\n",
			"docs/README.md": "# Docs\n",
			"x.ts": "export const x = 1;\n",
			"vendor/x.ts": "export const vendorX = 1;\n",
			".gitignore": ".env.local\nignored-dir/\n",
		});
		writeFileSync(join(root(), ".env.local"), "SECRET=1\n");
		mkdirSync(join(root(), "ignored-dir"), { recursive: true });
		writeFileSync(
			join(root(), "ignored-dir", "only-ignored.js"),
			"export const ignored = 1;\n",
		);
		const id = await linkTerminal();
		await printLines(id, [
			"README.md",
			"./README.md",
			".env.local",
			"only-ignored.js",
			"x.ts",
		]);

		await expectLinkAt(id, "./README.md");
		await expectLinkAt(id, ".env.local");
		await expectNoLinkAt(id, "README.md");
		await expectNoLinkAt(id, "only-ignored.js");
		await expectNoLinkAt(id, "x.ts");

		await modClickTerminalText(page, id, "./README.md");
		await expectFilesOn("README.md");
		await expect(subjectLabel(page)).not.toContainText("docs/");
	});

	test("AC28: a deleted tracked file links by path and by its unique bare name, and ⌘-click opens its diff", async () => {
		test.setTimeout(120_000);
		commitFiles({ "src/gone.ts": "export const goneMarker = 1;\n" });
		rmSync(join(root(), "src", "gone.ts"));
		const id = await linkTerminal();
		await printLines(id, ["gone.ts", "src/gone.ts"]);

		await expectLinkAt(id, "src/gone.ts");
		await expectLinkAt(id, "gone.ts");
		await modClickTerminalText(page, id, "src/gone.ts");
		await expectChangesOn("src/gone.ts", "goneMarker");
	});

	test("AC28: a renamed file deleted from disk links by its new name and opens Changes with the committed text on the original side and nothing on the modified side", async () => {
		test.setTimeout(150_000);
		commitFiles({ "old.ts": "export const oldMarker = 1;\n" });
		git(root(), "mv", "old.ts", "next.ts");
		rmSync(join(root(), "next.ts"));
		const id = await linkTerminal();
		await printLines(id, ["next.ts"]);

		await expectLinkAt(id, "next.ts");
		await modClickTerminalText(page, id, "next.ts");
		await expectOpenedSplit();
		await expect(inViewer(page, sel.modeTab("changes"))).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(subjectLabel(page)).toContainText("next.ts");
		await expect(inViewer(page, sel.diffEditor)).toContainText("oldMarker");

		await inViewer(page, sel.diffSide).click();
		await expect(inViewer(page, sel.diffOriginal)).toContainText("oldMarker");
		await expect(inViewer(page, sel.diffModified)).not.toContainText(
			"oldMarker",
		);
	});

	test("AC28: paths outside the worktree show no link and are never sent, and an absolute path inside it is sent only in its relative form", async () => {
		test.setTimeout(120_000);
		const inside = join(root(), "src", "index.ts");
		const id = await linkTerminal();
		await printLines(id, ["/etc/hosts", "../../etc/hosts", inside]);
		const before = (await linkRequests(page)).length;

		await expectLinkAt(id, inside);
		await expectNoLinkAt(id, "/etc/hosts", "never-sent");
		await expectNoLinkAt(id, "../../etc/hosts", "never-sent");

		const candidates = await candidatesSince(before);
		expect(candidates.map((c) => c.value).join("\n")).not.toContain(
			outsideCore("/etc/hosts"),
		);
		expect(candidates).toContainEqual({ kind: "path", value: "src/index.ts" });
		for (const candidate of candidates) {
			expect(candidate.value.startsWith("/")).toBe(false);
			expect(candidate.value).not.toContain(root());
		}
	});

	test("AC28: the real files:resolveTerminalLinks handler resolves a valid path and rejects an absolute path and one that climbs out", async () => {
		test.setTimeout(60_000);
		// The ids are published by the viewer's code-nav hygiene, mounted only while it is open.
		await openViewer(page);
		await page.waitForFunction(() =>
			Boolean(
				(window as unknown as { __codeNavTestRef?: object }).__codeNavTestRef,
			),
		);
		const call = (candidates: unknown[]) =>
			page.evaluate(async (list) => {
				const w = window as unknown as {
					__codeNavTestRef: { workspaceId: string; worktreeId: string };
					phingoo: {
						files: {
							resolveTerminalLinks?: (
								ws: string,
								wt: string,
								candidates: unknown[],
							) => Promise<unknown>;
						};
					};
				};
				const resolve = w.phingoo.files.resolveTerminalLinks;
				if (typeof resolve !== "function") return { missing: true };
				const { workspaceId, worktreeId } = w.__codeNavTestRef;
				try {
					return {
						ok: true,
						result: await resolve(workspaceId, worktreeId, list),
					};
				} catch (error) {
					return {
						ok: false,
						message: error instanceof Error ? error.message : String(error),
					};
				}
			}, candidates);

		const valid = await call([{ kind: "path", value: "src/index.ts" }]);
		expect(valid).toMatchObject({ ok: true });
		expect(valid).toMatchObject({
			result: [
				{ kind: "path", value: "src/index.ts", relativePath: "src/index.ts" },
			],
		});
		for (const value of ["/etc/hosts", "a/../../b"]) {
			const rejected = await call([{ kind: "path", value }]);
			expect(rejected, value).toMatchObject({ ok: false });
		}
	});

	test("AC28: a tracked symlink pointing outside the repo does not link by path or by bare name", async () => {
		test.setTimeout(120_000);
		const outside = join(userDataDir, "outside-target.txt");
		writeFileSync(outside, "outside\n");
		symlinkSync(outside, join(root(), "leak.txt"));
		git(root(), "add", "leak.txt");
		git(root(), "commit", "-q", "-m", "tracked symlink");
		const id = await linkTerminal();
		await printLines(id, ["src/index.ts", "leak.txt", "./leak.txt"]);

		await expectLinkAt(id, "src/index.ts");
		await expectNoLinkAt(id, "leak.txt");
		await expectNoLinkAt(id, "./leak.txt");
	});

	test("AC29: with the viewer open, ⌘-click on a changed path swaps the subject without a PTY resize, and on src/big.ts:58:7 reveals the line, both with focus kept in the terminal", async () => {
		test.setTimeout(180_000);
		commitFiles({
			"src/chg.ts": "export const chg = 1;\n",
			"src/big.ts": numbered("bigLine", 200),
		});
		writeFileSync(
			join(root(), "src", "chg.ts"),
			'export const chgMarker = "edited";\n',
		);
		const id = await linkTerminal();
		await openFileViaOverlay("src/index.ts");
		await expectPresentation(page, "split");
		await printLines(id, ["src/chg.ts", "src/big.ts:58:7"]);
		await waitForQuiet();
		const before = await resizeCounts(page);

		await modClickTerminalText(page, id, "src/chg.ts");
		await expectChangesOn("src/chg.ts", "chgMarker");
		await waitForQuiet();
		await expectResizeDeltas(before, { [id]: 0 });
		expect(await focusInTerminal()).toBe(true);

		await modClickTerminalText(page, id, "src/big.ts:58:7");
		await expectFilesOn("src/big.ts");
		await expectEditorShowsLine(58, "bigLine58");
		expect(await focusInTerminal()).toBe(true);
		await waitForQuiet();
		await expectResizeDeltas(before, { [id]: 0 });
	});

	test("link after Full: Full on, Close, then ⌘-click on a path at wide width opens the split", async () => {
		test.setTimeout(120_000);
		commitFiles({ "src/plain.ts": "export const plainMarker = 1;\n" });
		const id = await linkTerminal();
		await openViewer(page);
		await fullToggle(page).click();
		await expectPresentation(page, "full");
		await closeButton(page).click();
		await expect(viewerLocator(page)).toHaveCount(0);
		await printLines(id, ["src/plain.ts"]);

		await modClickTerminalText(page, id, "src/plain.ts");
		await expectOpenedSplit();
		await expect(subjectLabel(page)).toContainText("src/plain.ts");
	});

	test("dirty gate on ⌘-click: unsaved text in the inline editor, ⌘-click another path, Cancel leaves the subject unchanged", async () => {
		test.setTimeout(150_000);
		commitFiles({ "src/small.ts": "export const smallMarker = 1;\n" });
		const id = await linkTerminal();
		await openFileViaOverlay("src/index.ts");
		await typeIntoEditor("DIRTYTEXT");
		await printLines(id, ["src/small.ts"]);

		await modClickTerminalText(page, id, "src/small.ts");
		await expect(unsavedPrompt()).toBeVisible(FIRST_STEP);
		await page.getByRole("button", { name: "Cancel" }).click();
		await expect(unsavedPrompt()).toHaveCount(0);
		await expect(subjectLabel(page)).toContainText("src/index.ts");
		await expect(subjectLabel(page)).not.toContainText("src/small.ts");
		await expect(page.getByTestId("editor-dirty-bar")).toBeVisible();
	});
});

type CortexApp = { page: Page; close(): Promise<void> };

/** A second app with a seeded code-nav index, so the symbol search has results. */
async function launchCortexApp(): Promise<CortexApp> {
	const cortexRepo = createTestRepo();
	const root = realpathSync(mkdtempSync(join(tmpdir(), "cv-cn-")));
	const cacheRoot = join(root, "c");
	const navRoot = join(root, "n");
	const dataDir = join(root, "u");
	const repoKey = "cv-repo";
	const worktreeKey = "cv-wt";
	let cortexApp: ElectronApplication | undefined;
	try {
		for (const dir of [
			join(cacheRoot, repoKey),
			join(navRoot, repoKey),
			dataDir,
		]) {
			mkdirSync(dir, { recursive: true });
		}
		const wt = cortexRepo.worktreePath;
		writeFileSync(
			join(wt, "src", "utils.ts"),
			"export function parseConfig(input) {\n  return JSON.parse(input);\n}\n",
		);
		writeFileSync(
			join(wt, "src", "index.ts"),
			'import { parseConfig } from "./utils";\nexport function render() {\n  return parseConfig("{}");\n}\n',
		);
		const cortexDb = join(cacheRoot, repoKey, `${worktreeKey}.db`);
		makeCortexFixtureDb(cortexDb, {
			meta: {
				schemaVersion: "3.1",
				fingerprint: "cv-fp",
				indexedAt: "2026-06-04T00:00:00Z",
				dirtyAtIndex: "0",
				worktreePath: wt,
				repoKey,
				worktreeKey,
			},
			functions: [
				{
					qualified_name: "parseConfig",
					file: "src/utils.ts",
					line: 1,
					col: 1,
					end_line: 3,
					end_col: 1,
					exported: 1,
				},
				{
					qualified_name: "render",
					file: "src/index.ts",
					line: 2,
					col: 1,
					end_line: 4,
					end_col: 1,
					exported: 1,
				},
			],
			calls: [],
			imports: [{ from_path: "src/index.ts", to_path: "src/utils.ts" }],
			files: [
				{ path: "src/utils.ts", kind: "file" },
				{ path: "src/index.ts", kind: "file" },
			],
		});
		writeFileSync(
			join(cacheRoot, repoKey, `${worktreeKey}.meta.json`),
			JSON.stringify({
				worktreePath: wt,
				repoKey,
				worktreeKey,
				fingerprint: "cv-fp",
			}),
		);
		// install_path names a file that does not exist so the app does not run the
		// real indexer against this throwaway repo and race the seeded index.
		writeFileSync(
			join(dataDir, "config.toml"),
			[
				"[plugins.cortex]",
				"enabled = true",
				`install_path = "${join(dataDir, "no-such-ai-cortex")}"`,
				"",
			].join("\n"),
		);
		cortexApp = await electron.launch({
			args: ["out/main/index.js"],
			env: {
				...process.env,
				PHINGOO_E2E: "1",
				PHINGOO_E2E_PICK_PATH: cortexRepo.repoPath,
				PHINGOO_USER_DATA_PATH: dataDir,
				PHINGOO_WORKSPACE_STATE_PATH: join(dataDir, "workspace-state.json"),
				PHINGOO_CORTEX_CACHE_ROOT: cacheRoot,
				PHINGOO_CODE_NAV_CACHE_ROOT: navRoot,
			},
		});
		const cortexPage = await cortexApp.firstWindow({ timeout: 60_000 });
		await cortexPage.waitForFunction(() => "phingoo" in window);
		await cortexPage.evaluate(
			async (args) =>
				await (
					window as unknown as {
						__codeNavE2eIngest: (a: unknown) => Promise<unknown>;
					}
				).__codeNavE2eIngest(args),
			{
				cortexDbPath: cortexDb,
				dbPath: join(navRoot, repoKey, `${worktreeKey}.sqlite`),
			},
		);
		await cortexPage.getByRole("button", { name: "Browse" }).click();
		await expect(cortexPage.locator("#repo-path")).toHaveValue(
			cortexRepo.repoPath,
		);
		await cortexPage.getByRole("button", { name: "Load" }).click();
		await expect(
			cortexPage
				.getByRole("navigation", { name: "Worktree sessions" })
				.getByRole("button", { name: /feature-a/i }),
		).toBeVisible({ timeout: 15_000 });
		return {
			page: cortexPage,
			close: async () => {
				try {
					await closeApp(cortexApp);
				} finally {
					rmSync(root, { recursive: true, force: true });
					cortexRepo.cleanup();
				}
			},
		};
	} catch (error) {
		try {
			await closeApp(cortexApp);
		} finally {
			rmSync(root, { recursive: true, force: true });
			cortexRepo.cleanup();
		}
		throw error;
	}
}
