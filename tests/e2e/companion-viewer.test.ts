/**
 * E2E for the terminal companion viewer, slice 1 (split layout). Written
 * before the UI exists: every test here fails until the split, tab strip,
 * divider and Full handling land.
 * Spec: docs/design-specs/2026-12-21-terminal-companion-viewer-design.md
 */
import {
	test,
	expect,
	type ElectronApplication,
	type Page,
} from "@playwright/test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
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
	closeButton,
	ensureViewerClosed,
	expectLine,
	expectPresentation,
	featureSessionButton,
	focusSlot,
	fullToggle,
	launchCompanionApp,
	logicalLines,
	mainSessionButton,
	openViewer,
	persistedSession,
	persistedSplitRatio,
	resizeCounts,
	restartCompanionApp,
	sel,
	selectSession,
	setTheme,
	setWorkAreaWidth,
	useLayout,
	viewerLocator,
	viewerRatio,
	visibleTerminalSessionId,
	workAreaLocator,
	type LaunchedApp,
} from "./helpers/companion";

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

	await openViewer(page);
	await expect
		.poll(() => persistedSession(userDataDir, mainId())?.viewerOpen)
		.toBe(true);
	expect(snapshot()).toEqual(before);

	await page.keyboard.press(`${MOD}+j`);
	await expect(viewerLocator(page)).toHaveCount(0);
	await expect
		.poll(() => persistedSession(userDataDir, mainId())?.viewerOpen)
		.toBe(false);
	expect(snapshot()).toEqual(before);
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
