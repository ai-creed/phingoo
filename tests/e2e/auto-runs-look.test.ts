/**
 * What auto-runs look like in the built app, in every theme: where a board
 * row's text is drawn, the focus rings of the insights header, and the signal,
 * contrast and motion of a sidebar row.
 */
import { test, expect, type Locator, type Page } from "@playwright/test";
import type { PhingooDesktopApi } from "../../shared/contracts/commands";
import {
	answers,
	boardRow,
	dashboard,
	expectBoard,
	launch,
	openRepo,
	openRunsTab,
	runId,
	runIn,
	setUp,
	showRunsTab,
	tearDown,
	type Harness,
} from "./helpers/auto-runs";
import {
	featureSessionButton,
	mainSessionButton,
	selectSession,
	sessionNav,
	setTheme,
	THEMES,
	visibleTerminalSessionId,
} from "./helpers/companion";
import { flawsOf, lookOf } from "./helpers/look";

let h: Harness;

test.afterEach(async () => {
	await tearDown(h);
});

/** How far the text of each cell of a board row runs past the cell, in px. */
function textPastCells(page: Page, id: string): Promise<number[]> {
	return boardRow(page, id).evaluate((row) =>
		[...row.children].map((cell) => {
			const range = document.createRange();
			range.selectNodeContents(cell);
			const box = cell.getBoundingClientRect();
			const past = [...range.getClientRects()].map((text) =>
				Math.max(text.right - box.right, text.bottom - box.bottom),
			);
			return Math.max(0, Math.round(Math.max(...past)));
		}),
	);
}

const sidebarButton = (page: Page, name: string) =>
	sessionNav(page).getByRole("button", { name });
const markedRow = (page: Page) =>
	page.locator('.shell-sidebar__row:has([aria-label^="auto-run"])');

/** The feature worktree with a terminal, so that its row can be selected. */
async function startWithTerminal(): Promise<void> {
	h = setUp();
	h.stub.writeAutoRuns(answers([]));
	await launch(h);
	await openRepo(h);
	await selectSession(h.page, featureSessionButton(h.page));
	await visibleTerminalSessionId(h.page);
}

/** Makes the feature worktree that of a run in `state`. */
async function mark(state: string, tier: string): Promise<void> {
	const run = runIn(h.repo, { id: runId("a1"), name: "marked", state });
	h.stub.writeAutoRuns(answers([run]));
	await h.page.evaluate(() =>
		(
			window as unknown as { phingoo: Pick<PhingooDesktopApi, "autoRuns"> }
		).phingoo.autoRuns.refresh(),
	);
	await expect(markedRow(h.page)).toHaveAttribute("data-attention", tier);
}

async function select(marked: boolean): Promise<void> {
	const row = markedRow(h.page);
	const item = row.locator("button.shell-sidebar__item");
	await (marked ? item : mainSessionButton(h.page)).click();
	await expect(row).toHaveAttribute("data-selected", String(marked));
	await h.page.mouse.move(700, 500);
}

test("a halted run's row on the collapsed rail differs from a working one's", async () => {
	await startWithTerminal();
	const row = markedRow(h.page);
	const shots = new Map<string, Buffer>();
	await sidebarButton(h.page, "Collapse sidebar").click();
	for (const [state, tier] of [
		["running", "idle"],
		["halted", "actionRequired"],
	]) {
		await mark(state, tier);
		for (const selected of [true, false]) {
			await select(selected);
			for (const theme of THEMES) {
				await setTheme(h.page, theme);
				const name = `${theme} ${selected ? "selected" : "not selected"}`;
				const shot = await row.screenshot({ animations: "disabled" });
				if (state === "running") {
					shots.set(name, shot);
				} else {
					expect.soft(shot.equals(shots.get(name)!), name).toBe(false);
					const { marks } = await lookOf(row);
					expect.soft(marks["row-action-dot"], name).toBeGreaterThanOrEqual(3);
				}
			}
		}
	}
});

test("an auto-run's sidebar row is still and legible in every state", async () => {
	test.setTimeout(120_000);
	await startWithTerminal();
	const row = markedRow(h.page);
	const terminalDot = row.locator(".shell-sidebar__process-indicator");
	for (const [state, tier] of [
		["halted", "actionRequired"],
		["done", "ready"],
		["running", "idle"],
	]) {
		await mark(state, tier);
		for (const selected of [true, false]) {
			await select(selected);
			for (const rail of [false, true]) {
				if (rail) await sidebarButton(h.page, "Collapse sidebar").click();
				// So that a focus set by script shows as one set by the keyboard.
				await h.page.keyboard.press("Shift");
				for (const theme of THEMES) {
					await setTheme(h.page, theme);
					const name = [
						theme,
						state,
						selected ? "selected" : "not selected",
						rail ? "rail" : "open",
					].join(", ");
					// The terminal's own signal is part of the row.
					for (const process of rail ? [""] : ["actionRequired", "exited"]) {
						if (process) {
							await terminalDot.evaluate(
								(dot, value) => dot.setAttribute("data-state", value),
								process,
							);
						}
						expect.soft(flawsOf(await lookOf(row)), name).toEqual([]);
					}
					for (const control of await row.locator("button").all()) {
						await control.focus();
						const { marks } = await lookOf(control);
						expect
							.soft(marks.focus, `${name}, focus`)
							.toBeGreaterThanOrEqual(3);
					}
				}
				if (rail) await sidebarButton(h.page, "Expand sidebar").click();
			}
		}
	}
});

test("a row that is not an auto-run's keeps its moving signal", async () => {
	await startWithTerminal();
	const row = h.page.locator(".shell-sidebar__row").first();
	for (const [theme, moving] of [
		["dark", ["shell-sidebar-action-glow", "shell-sidebar-action-ring"]],
		["tui", ["tui-attention-border-action"]],
	] as const) {
		await setTheme(h.page, theme);
		await row.evaluate((el) =>
			el.setAttribute("data-attention", "actionRequired"),
		);
		expect((await lookOf(row)).moving.sort()).toEqual(moving);
	}
});

test("the insights header shows where the keyboard is in every theme", async () => {
	test.setTimeout(120_000);
	h = setUp();
	const run = runIn(h.repo, { id: runId("a1"), name: "working" });
	h.stub.writeAutoRuns(answers([run]));
	await launch(h);
	await openRepo(h);
	await openRunsTab(h.page);
	await expectBoard(h.page, [run.id]);
	const pressAndExpectRing = async (
		page: Page,
		key: string,
		control: Locator,
		name: string,
	) => {
		await page.keyboard.press(key);
		await expect(control).toBeFocused();
		// Polled: the tabs fade from one theme's colours to the next.
		await expect
			.poll(async () => (await lookOf(control)).marks.focus, { message: name })
			.toBeGreaterThanOrEqual(3);
	};

	const names = ["overview", "workspaces", "runs", "memory", "⧉ detach", "✕"];
	const controls = dashboard(h.page).locator(".idb-head button");
	await expect(controls).toHaveText(names);
	await expect(controls.nth(2)).toHaveClass("on");
	for (const theme of THEMES) {
		await setTheme(h.page, theme);
		await h.page.locator(".insights-overlay").focus();
		for (const [i, name] of names.entries()) {
			const control = controls.nth(i);
			await pressAndExpectRing(h.page, "Tab", control, `${theme} ${name}`);
		}
	}

	const opened = h.app!.waitForEvent("window");
	await dashboard(h.page).getByTitle("Detach into its own window").click();
	const detached = await opened;
	// The window hears of a theme only once its effects have run. They run
	// together, and one of them asks for the runs that the board then shows.
	await showRunsTab(detached);
	await expectBoard(detached, [run.id]);
	const reattach = dashboard(detached).getByTitle("Reattach to main window");
	for (const theme of THEMES) {
		await setTheme(h.page, theme);
		await expect(detached.locator("html")).toHaveAttribute("data-theme", theme);
		await dashboard(detached).locator(".idb-head button").first().focus();
		const name = `${theme} reattach`;
		await pressAndExpectRing(detached, "Shift+Tab", reattach, name);
	}
});

test("a board row's text stays in its cells", async () => {
	h = setUp();
	const long = runIn(h.repo, {
		id: runId("a1"),
		name: "long",
		state: "waiting_for_the_operator_to_decide",
		supervisor: {
			origin: "ci:build_machine_with_a_long_name.local",
			since: "2026-12-09T19:12:00.000Z",
		},
		stateSince: "2026-12-09T19:12:00.000Z",
	});
	const plain = runIn(h.repo, { id: runId("b2"), name: "plain" });
	h.stub.writeAutoRuns(answers([long, plain]));
	await launch(h);
	await openRepo(h);
	await h.app!.evaluate(({ BrowserWindow }) =>
		BrowserWindow.getAllWindows()[0]!.setContentSize(1200, 900),
	);
	await openRunsTab(h.page);
	await expectBoard(h.page, [long.id, plain.id]);

	for (const theme of THEMES) {
		await setTheme(h.page, theme);
		for (const run of [long, plain]) {
			expect
				.soft(await textPastCells(h.page, run.id), `${theme} ${run.name}`)
				.toEqual([0, 0, 0, 0, 0, 0]);
		}
		// One line each: only what does not fit may wrap.
		const word = boardRow(h.page, plain.id).locator(".hw");
		expect.soft((await word.boundingBox())!.height, theme).toBeLessThan(20);
	}
});
