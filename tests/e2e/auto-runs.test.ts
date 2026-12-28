/**
 * The auto-runs board in the built app, against the whisper stub: the runs tab,
 * a run's view, the sidebar rows and the jump to a terminal.
 */
import {
	test,
	expect,
	type ElectronApplication,
	type Locator,
	type Page,
} from "@playwright/test";
import { execFileSync } from "node:child_process";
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
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { AutoRun, AutoRunShow } from "../../shared/models/auto-run";
import {
	AUTO_RUNS_ON_JUMP,
	type AutoRunJump,
} from "../../shared/contracts/auto-runs";
import type { PhingooDesktopApi } from "../../shared/contracts/commands";
import { phingooOrigin } from "../../shared/contracts/terminal-env";
import { MOUNT_PENDING_TIMEOUT_MS } from "../../src/features/terminals/logic/agent-launch";
import {
	makeShow,
	makeTurnPage,
} from "../unit/plugins/helpers/make-auto-run-json";
import { closeApp } from "./fixtures/close-app";
import { createSecondTestRepo } from "./fixtures/create-second-test-repo";
import type { TestRepo } from "./fixtures/create-test-repo";
import {
	answers,
	autoRunRow,
	boardRow,
	closeInsights,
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
	activeElementIn,
	addWorkspaceByPath,
	closeButton,
	ensureViewerClosed,
	expectLine,
	expectPresentation,
	featureSessionButton,
	fullToggle,
	hoverTerminalText,
	inViewer,
	mainSessionButton,
	MOD,
	modClickTerminalText,
	NARROW_WORK_AREA,
	openViewer,
	openViewerInMode,
	selectSession,
	sessionNav,
	setWorkAreaWidth,
	terminalUnderlineAt,
	viewerLocator,
	visibleTerminalSessionId,
	WIDE_WORK_AREA,
} from "./helpers/companion";
import { holdIpc } from "./helpers/hold-ipc";
import { git, moveRepo } from "./helpers/repo-git";
import { ensureReviewRailOpen } from "./helpers/review-overlay";

const PEEK = "live session · last screen · read-only";

type BridgeWindow = {
	phingoo: Pick<PhingooDesktopApi, "autoRuns" | "plugins" | "terminals">;
};

const terminalOrigin = (terminalSessionId: string) => ({
	origin: phingooOrigin(terminalSessionId),
	since: "2026-12-09T19:12:00.000Z",
});

const runningTerminals = (page: Page) =>
	page.evaluate(async () => {
		const { terminals } = (window as unknown as BridgeWindow).phingoo;
		return (await terminals.list()).map(({ id }) => id);
	});

const savedPane = (id: string, command: string | null = null) => ({
	id,
	origin: "adHoc",
	presetId: null,
	label: "saved shell",
	command,
	pinned: false,
	terminalSessionId: null,
});

const statePath = (stub: Harness["stub"]) =>
	join(stub.userDataDir, "workspace-state.json");

/** The selected worktree and the terminals of the feature session, as saved. */
function savedSelection({ stub, repo }: Harness) {
	const { snapshot } = JSON.parse(readFileSync(statePath(stub), "utf8"))
		.workspaces[0];
	return {
		selected: snapshot.selectedWorktreeId,
		inFeature: snapshot.worktreeSessions
			.find(
				({ worktreeId }: { worktreeId: string }) =>
					worktreeId === repo.worktreePath,
			)
			.processSessions.map(
				({ terminalSessionId }: { terminalSessionId: string | null }) =>
					terminalSessionId,
			),
	};
}

/** Saves workspaces for a start that loads only the first; gives its env. */
function saveWorkspaces(
	{ stub }: Harness,
	repos: TestRepo[],
	featurePanes: ReturnType<typeof savedPane>[] = [],
) {
	const workspaces = repos.map(({ repoPath, worktreePath }) => ({
		workspaceId: `workspace:${repoPath}`,
		repositoryPath: repoPath,
		repoId: null,
		snapshot: {
			repositoryPath: repoPath,
			repoId: null,
			selectedWorktreeId: repoPath,
			commandPresets: [],
			worktreeSessions: [repoPath, worktreePath].map((worktreeId) => {
				const panes = worktreeId === worktreePath ? featurePanes : [];
				return {
					worktreeId,
					title: "",
					note: "",
					reviewMode: "files",
					viewerMode: "file",
					selectedFilePath: null,
					selectedChangedFilePath: null,
					activeProcessSessionId: null,
					nextAdHocNumber: 1,
					processSessions: panes,
					// Saved without a layout, a session keeps only one of its panes.
					...(panes.length === 2 && {
						terminalLayoutId: "2-v",
						slotProcessIds: panes.map(({ id }) => id),
					}),
				};
			}),
		},
	}));
	const state = statePath(stub);
	writeFileSync(
		state,
		JSON.stringify({
			version: 2,
			restorePreference: "alwaysRestore",
			activeWorkspaceId: workspaces[0]!.workspaceId,
			workspaceOrder: workspaces.map(({ workspaceId }) => workspaceId),
			workspaces,
		}),
	);
	writeFileSync(
		join(stub.userDataDir, "settings.json"),
		JSON.stringify({
			version: 1,
			restorePreference: "alwaysRestore",
			restoreDepth: "activeOnly",
		}),
	);
	return { PHINGOO_WORKSPACE_STATE_PATH: state };
}

const runView = (page: Page) => dashboard(page).getByTestId("run-view");

async function expectRunViewOnScreen(page: Page): Promise<void> {
	for (const part of [".rv-top", ".rv-tl"]) {
		const locator = runView(page).locator(part);
		await expect(locator).toBeInViewport();
		await expect
			.poll(async () => {
				const box = await locator.boundingBox();
				return box !== null && box.width > 0 && box.height > 0;
			})
			.toBe(true);
	}
}

/** The terminal holds the keyboard, and what is typed reaches its shell. */
async function expectTerminalFocused(
	page: Page,
	terminalSessionId: string,
	marker: string,
): Promise<void> {
	await expect
		.poll(() =>
			activeElementIn(
				page,
				`[data-terminal-session-id="${terminalSessionId}"]`,
			),
		)
		.toBe(true);
	// The quotes keep the typed line itself from matching the printed one.
	await page.keyboard.type(`echo ${marker.slice(0, 1)}""${marker.slice(1)}\n`);
	await expectLine(page, terminalSessionId, marker);
}

/**
 * "go to" of a run that sits on no worktree, in the window that insights is
 * detached into.
 */
async function detachedGoTo(h: Harness, supervisor: string): Promise<Locator> {
	const run = runIn(h.repo, {
		id: runId("a1"),
		name: "supervised",
		worktree: join(h.repo.repoPath, ".worktrees", "gone"),
		supervisor: terminalOrigin(supervisor),
	});
	h.stub.writeAutoRuns(answers([run]));
	await openRunsTab(h.page);
	const opened = h.app!.waitForEvent("window");
	await dashboard(h.page).getByTitle("Detach into its own window").click();
	const detached = await opened;
	await showRunsTab(detached);
	await expectBoard(detached, [run.id]);
	await boardRow(detached, run.id).click();
	return runView(detached).getByRole("button", {
		name: /^go to .* · terminal$/,
	});
}

const floatingShell = (page: Page) =>
	page.getByTestId("floating-shell-popover");

async function minimizeFloatingShell(page: Page): Promise<void> {
	await page.getByTestId("floating-shell-minimize").click();
	await expect(floatingShell(page)).toHaveCount(0);
}

/** Leaves it minimized; gives its terminal. */
async function startFloatingShell(page: Page): Promise<string> {
	await page.keyboard.press(`${MOD}+Shift+T`);
	const popover = floatingShell(page);
	await expect(popover).toBeVisible();
	const terminal = (await popover
		.locator(".shell-terminal-pane")
		.getAttribute("data-terminal-session-id"))!;
	await minimizeFloatingShell(page);
	return terminal;
}

const editorText = (page: Page) =>
	page.locator(".monaco-editor .view-lines").first();

/** Needs the review rail; leaves NOTES.md unsaved. */
async function typeInNotes(page: Page, text: string): Promise<void> {
	await page.getByRole("tab", { name: "Files" }).click();
	await page
		.locator(".shell-list__item--tree")
		.filter({ hasText: /^NOTES\.md/ })
		.click();
	await inViewer(page, "button").getByText("Source").click();
	await editorText(page).click();
	await page.keyboard.type(text);
	await expect(page.getByTestId("editor-dirty-bar")).toBeVisible();
}

/** On a narrow window, where the view covers the terminals. */
async function expectUnsaved(page: Page, text: string): Promise<void> {
	await expectPresentation(page, "forced-full");
	await expect(editorText(page)).toContainText(text);
	await expect(page.getByTestId("editor-dirty-bar")).toBeVisible();
}

const unsavedQuestion = (page: Page) =>
	page.getByRole("heading", { name: /unsaved changes/i });

async function cancelUnsavedQuestion(page: Page): Promise<void> {
	await expect(unsavedQuestion(page)).toBeVisible();
	await page.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(unsavedQuestion(page)).toHaveCount(0);
}

const TYPED = "typed-since-the-jump";

/** Leaves the floating supervisor for a file, types there and comes back. */
async function typeInNotesAndReturn(
	page: Page,
	supervisor: string,
): Promise<void> {
	await minimizeFloatingShell(page);
	await ensureReviewRailOpen(page);
	await typeInNotes(page, TYPED);
	await page.locator(".floating-shell-pill__body").click();
	await floatingShell(page).locator(".xterm").click();
	await expectTerminalFocused(page, supervisor, "back-again");
	await expectUnsaved(page, TYPED);
}

/** Lets the held shell start; gives its terminal once that has its pane. */
async function releaseShell(
	page: Page,
	creations: Awaited<ReturnType<typeof holdIpc>>,
): Promise<string> {
	const before = await runningTerminals(page);
	const started = async () =>
		(await runningTerminals(page)).filter((id) => !before.includes(id));
	await creations.release();
	await expect.poll(started, { timeout: 15_000 }).toHaveLength(1);
	const [terminal] = await started();
	await expect(
		page.locator(`[data-terminal-session-id="${terminal}"]`),
	).toHaveCount(1);
	return terminal!;
}

/** After `typeInNotesAndReturn`: neither the text nor the keyboard is lost. */
async function expectNothingLost(
	page: Page,
	supervisor: string,
): Promise<void> {
	await expectTerminalFocused(page, supervisor, "still-here");
	await expectUnsaved(page, TYPED);
	await expect(unsavedQuestion(page)).toHaveCount(0);

	// The floating shell lies over the button that closes the view.
	await minimizeFloatingShell(page);
	await closeButton(page).click();
	await cancelUnsavedQuestion(page);
	await expectUnsaved(page, TYPED);
}

/** Agent commands that only say that they ran; gives the env to launch with. */
function fakeAgents({ home }: Harness): Record<string, string> {
	const bin = join(home, "bin");
	mkdirSync(bin);
	for (const name of ["whisper", "claude", "codex"]) {
		writeFileSync(join(bin, name), `#!/bin/sh\necho "started ${name}"\n`, {
			mode: 0o755,
		});
	}
	// A login shell on macOS puts the system's folders, and with them the
	// operator's own agents, before a PATH that it inherits.
	writeFileSync(join(home, ".zprofile"), `PATH='${bin}':"$PATH"\n`);
	return { SHELL: "/bin/zsh", PHINGOO_FAKE_AGENT_CLIS: "claude,codex" };
}

/** Every process below `pid`, as "<pid> <command>". */
function descendantsOf(pid: number): string[] {
	const all = execFileSync("ps", ["-axo", "pid=,ppid=,command="], {
		encoding: "utf8",
	})
		.split("\n")
		.map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line))
		.filter((match) => match !== null)
		.map(([, own, parent, command]) => ({ own, parent, command }));
	const below = (parent: string): string[] =>
		all
			.filter((process) => process.parent === parent)
			.flatMap(({ own, command }) => [`${own} ${command}`, ...below(own)]);
	return below(String(pid));
}

function isRunning(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

const QUITS: [string, (app: ElectronApplication) => Promise<void>][] = [
	["quitting", (app) => app.evaluate(({ app }) => app.quit())],
	[
		// The order the native updater keeps: it closes the windows itself, and
		// quits once the last one is gone.
		"restarting for an update",
		(app) =>
			app.evaluate(({ app, autoUpdater, BrowserWindow }) => {
				app.once("window-all-closed", () => app.quit());
				autoUpdater.emit("before-quit-for-update");
				for (const window of BrowserWindow.getAllWindows()) window.close();
			}),
	],
];

test.describe("auto-runs board", () => {
	let h: Harness;

	test.afterEach(async () => {
		await tearDown(h);
	});

	test("the board lists exactly the runs whisper returns", async () => {
		h = setUp();
		const of = (suffix: string, state: string, name: string, hour: number) =>
			runIn(h.repo, {
				id: runId(suffix),
				name,
				state,
				createdAt: `2026-12-09T${hour}:00:00.000Z`,
			});
		// Within each group the list's order is neither the order by id, by name
		// nor by age, either way round.
		const runs = [
			of("e5", "running", "kappa", 11),
			of("b2", "halted", "gamma", 11),
			of("f6", "running", "delta", 10),
			of("c3", "canceled", "alpha", 10),
			of("d4", "running", "epsilon", 12),
			of("a1", "paused_by_a_newer_whisper", "beta", 12),
		];
		h.stub.writeAutoRuns(answers(runs));
		await launch(h);
		await openRepo(h);
		await openRunsTab(h.page);

		await expect
			.poll(() =>
				dashboard(h.page)
					.locator(".rb-section")
					.evaluateAll((sections) =>
						sections.map((section) => ({
							group: section.querySelector(".rb-group")?.textContent,
							ids: [...section.querySelectorAll("[data-run-id]")].map((row) =>
								row.getAttribute("data-run-id"),
							),
						})),
					),
			)
			.toEqual([
				{
					group: "needs you (3)",
					ids: [runId("b2"), runId("c3"), runId("a1")],
				},
				{
					group: "in flight (3)",
					ids: [runId("e5"), runId("f6"), runId("d4")],
				},
			]);
	});

	test("a row opens its run", async () => {
		h = setUp();
		const run = runIn(h.repo, { id: runId("a1"), name: "open-me" });
		h.stub.writeAutoRuns(answers([run], { showDelayMs: 3_000 }));
		await launch(h);
		await openRepo(h);
		await openRunsTab(h.page);
		const view = runView(h.page);

		for (const open of [
			() => boardRow(h.page, run.id).click(),
			() => boardRow(h.page, run.id).press("Enter"),
		]) {
			await open();
			// Read in one go: the reading lines say `show` has not returned, so the
			// name and the facts beside them were drawn without it.
			await expect
				.poll(() =>
					view.evaluate((root) => {
						const onScreen = (selector: string) =>
							[...root.querySelectorAll(selector)]
								.filter((element) => {
									const box = element.getBoundingClientRect();
									return (
										element.checkVisibility() &&
										box.width > 0 &&
										box.height > 0 &&
										box.top < window.innerHeight &&
										box.bottom > 0
									);
								})
								.map((element) => element.textContent);
						return {
							name: onScreen(".rv-name"),
							labels: onScreen(".rv-fact .k"),
							values: onScreen(".rv-fact .v"),
							reading: onScreen(".ld"),
						};
					}),
				)
				.toEqual({
					name: ["open-me"],
					labels: ["where it is", "whose turn", "watched by", "resumes"],
					values: [
						"plan execution · task 61 of 66",
						"claude",
						"nobody",
						"0 of 2 by the supervisor",
					],
					reading: [
						"reading the phases",
						"reading what they said",
						"reading the timeline",
						"reading halts and resumes",
					],
				});
			await expect(view.locator(".ld")).toHaveCount(0);
			await expectRunViewOnScreen(h.page);
			await h.page.keyboard.press("Escape");
			await expect(view).toHaveCount(0);
			await expect(boardRow(h.page, run.id)).toBeVisible();
		}
	});

	test("expanding a turn reads it once", async () => {
		h = setUp();
		const run = runIn(h.repo, { id: runId("a1"), name: "turns" });
		const turn = (id: string, agent: string, startedAt: string) => ({
			id,
			agent,
			role: null,
			round: 1,
			startedAt,
			endedAt: null,
			entryCount: 2,
			summary: null,
		});
		const phases: AutoRunShow["phases"] = [
			{
				name: "plan-execution",
				startedAt: run.createdAt,
				endedAt: null,
				outcome: null,
				turns: [
					turn("t-new", "claude", "2026-12-09T18:30:00.000Z"),
					turn("t-old", "codex", "2026-12-09T17:30:00.000Z"),
				],
			},
		];
		const entry = (text: string) => ({
			at: "2026-12-09T17:40:00.000Z",
			actor: "codex",
			kind: "message",
			text,
		});
		h.stub.writeAutoRuns(
			answers([run], {
				shows: { [run.id]: makeShow(run, { phases }) },
				turns: {
					"t-new|": makeTurnPage("t-new", []),
					"t-old|": makeTurnPage("t-old", [entry("the later words")], "c1"),
					"t-old|c1": makeTurnPage("t-old", [entry("the earlier words")]),
				},
			}),
		);
		await launch(h);
		await openRepo(h);
		await openRunsTab(h.page);
		await boardRow(h.page, run.id).click();

		const old = runView(h.page).locator('[data-turn="t-old"]');
		const head = old.locator(".tl-hd");
		const more = old.getByRole("button", {
			name: "show earlier entries of this turn",
		});
		await head.click();
		await expect(old).toContainText("the later words");
		await head.click();
		await expect(old).not.toContainText("the later words");
		await head.click();
		await expect(old).toContainText("the later words");

		await more.click();
		await expect(old).toContainText("the earlier words");
		await expect(old).toContainText("the later words");
		await expect(more).toHaveCount(0);

		// Turn reads run one at a time, so a second first-page read asked for by
		// the reopening would be listed before the earlier page's.
		const argv = ["auto-run", "show", run.id, "--turn", "t-old"];
		const tail = ["--limit", "50", "--json"];
		expect(
			h.stub
				.autoRunInvocations()
				.map((call) => call.argv)
				.filter((call) => call.includes("t-old")),
		).toEqual([
			[...argv, ...tail],
			[...argv, "--before", "c1", ...tail],
		]);
	});

	test("the peek shows bytes and takes no input", async () => {
		h = setUp();
		const run = runIn(h.repo, { id: runId("a1"), name: "peek" });
		const logDir = join(h.stub.stateRoot, "auto-runs", run.id);
		mkdirSync(logDir, { recursive: true });
		const logOf = (agent: string) => join(logDir, `mount-${agent}.log`);
		writeFileSync(logOf("claude"), "first-line\r\n");
		writeFileSync(logOf("codex"), "codex-said-this\r\n");
		const show = makeShow(run);
		const [claude, codex] = show.agents;
		const screen = { cols: 80, rows: 10 };
		show.agents = [
			{ ...claude!, sessionLog: logOf("claude"), screen },
			{ ...codex!, sessionLog: logOf("codex"), screen, alive: false },
		];
		h.stub.writeAutoRuns(answers([run], { shows: { [run.id]: show } }));
		await launch(h);
		await openRepo(h);
		await openRunsTab(h.page);
		await boardRow(h.page, run.id).click();
		await expectRunViewOnScreen(h.page);

		const panes = runView(h.page).locator(".rv-agent");
		const peek = runView(h.page).getByRole("region", { name: PEEK });
		const rows = peek.locator(".xterm-rows");
		await expect(rows).toContainText("first-line");
		// The session that is over says so where its screen would be.
		await expect(panes.nth(1).locator(".rv-peek")).toHaveText("session ended");
		await expect(peek).toHaveCount(1);
		await expect(panes.nth(1).locator(".xterm")).toHaveCount(0);

		appendFileSync(logOf("claude"), "appended-line\r\n");
		await expect(rows).toContainText("appended-line", { timeout: 3_000 });

		const log = readFileSync(logOf("claude"));
		const before = h.stub.autoRunInvocations().length;
		await peek.click();
		await expect(peek).toBeFocused();
		await h.page.keyboard.type("typed-into-the-peek\n");
		for (const target of [peek, peek.locator(".xterm-helper-textarea")]) {
			await target.evaluate((element) => {
				const clipboardData = new DataTransfer();
				clipboardData.setData("text/plain", "pasted-into-the-peek\n");
				element.dispatchEvent(
					new ClipboardEvent("paste", { clipboardData, bubbles: true }),
				);
			});
		}
		expect(readFileSync(logOf("claude"))).toEqual(log);

		// A further round trip through the app: anything the typing had sent
		// would have reached the stub by now.
		appendFileSync(logOf("claude"), "after-typing\r\n");
		await expect(rows).toContainText("after-typing");
		await expect(rows).not.toContainText("into-the-peek");
		for (const { argv } of h.stub.autoRunInvocations().slice(before)) {
			expect(["list", "show"]).toContain(argv[1]);
		}
	});

	test("Escape still works once the focused control has gone away", async () => {
		h = setUp();
		await launch(h);
		const terminal = await openRepo(h);
		// In no workspace, so without a supervisor there is nowhere to go.
		const outside = join(h.home, "outside");
		const list = (over: Partial<AutoRun>) => {
			const run = runIn(h.repo, {
				id: runId("a1"),
				name: "focus",
				repoRoot: outside,
				worktree: join(outside, "worktree"),
				...over,
			});
			h.stub.writeAutoRuns(answers([run]));
		};
		const view = runView(h.page);
		const row = boardRow(h.page, runId("a1"));
		const jump = view.locator(".rv-top .idb-act.primary");

		list({ supervisor: terminalOrigin(terminal) });
		await openRunsTab(h.page);
		await expectBoard(h.page, [runId("a1")]);
		await row.click();
		await jump.focus();
		await expect(jump).toBeFocused();
		list({});
		await expect(jump).toBeDisabled({ timeout: 20_000 });
		await expect(view.getByRole("button", { name: "‹ runs" })).toBeFocused();
		await h.page.keyboard.press("Escape");
		await expect(view).toHaveCount(0);
		await expect(row).toBeFocused();

		list({ state: "halted" });
		await expect(dashboard(h.page).locator(".rb-group")).toHaveText(
			"needs you (1)",
			{ timeout: 20_000 },
		);
		await expect(row).toBeFocused();
		await h.page.keyboard.press("Escape");
		await expect(dashboard(h.page)).toHaveCount(0);
	});

	test("a marked row opens the run until it has a terminal", async () => {
		h = setUp();
		const run = runIn(h.repo, { id: runId("a1"), name: "marked" });
		h.stub.writeAutoRuns(answers([run]));
		await launch(h);
		await openRepo(h);
		const row = autoRunRow(h.page, "feature-a");
		const main = mainSessionButton(h.page);

		await row.click();
		await expectRunViewOnScreen(h.page);
		await expect(main).toHaveAttribute("data-selected", "true");
		await expect(row).toHaveAttribute("data-selected", "false");
		await h.page.keyboard.press("Escape");
		await expect(boardRow(h.page, run.id)).toBeVisible();

		h.stub.writeAutoRuns(answers([]));
		await expectBoard(h.page, []);
		await closeInsights(h.page);
		await selectSession(h.page, featureSessionButton(h.page));
		await visibleTerminalSessionId(h.page);

		h.stub.writeAutoRuns(answers([run]));
		await openRunsTab(h.page);
		await expectBoard(h.page, [run.id]);
		await closeInsights(h.page);

		await selectSession(h.page, main);
		await selectSession(h.page, row);
		await expect(dashboard(h.page)).toHaveCount(0);

		await selectSession(h.page, main);
		await sessionNav(h.page).locator(".run-card").click();
		await expectRunViewOnScreen(h.page);
		await expect(main).toHaveAttribute("data-selected", "true");
		await expect(row).toHaveAttribute("data-selected", "false");
	});

	test("a marked row that is renamed without being opened has its title after a restart, and opens the run", async () => {
		h = setUp();
		const env = saveWorkspaces(h, [h.repo]);
		h.stub.writeAutoRuns(
			answers([runIn(h.repo, { id: runId("a1"), name: "marked" })]),
		);
		await launch(h, env);

		await autoRunRow(h.page, "feature-a").focus();
		await h.page.keyboard.press("F2");
		const name = h.page.getByRole("textbox", { name: "Rename session" });
		await name.fill("night shift");
		await name.press("Enter");
		await expect(autoRunRow(h.page, "night shift")).toBeVisible();
		await expect
			.poll(() => readFileSync(env.PHINGOO_WORKSPACE_STATE_PATH, "utf8"))
			.toContain("night shift");

		await closeApp(h.app);
		await launch(h, env);
		const row = autoRunRow(h.page, "night shift");
		await row.click({ timeout: 30_000 });
		await expectRunViewOnScreen(h.page);
		await expect(row).toHaveAttribute("data-selected", "false");
	});

	test("an older whisper changes nothing but the runs tab", async () => {
		h = setUp({ engineVersion: null });
		h.stub.writeFixture({
			schemaVersion: 6,
			collabs: [
				{
					collab_id: "c1",
					workspace_root: h.repo.worktreePath,
					status: "active",
				},
			],
			daemons: [
				{ collab_id: "c1", last_heartbeat_at: new Date().toISOString() },
			],
			workflows: [
				{
					workflow_id: "wf1",
					collab_id: "c1",
					status: "running",
					current_phase_index: 0,
				},
			],
			phases: [
				{
					phase_run_id: "pr1",
					workflow_id: "wf1",
					phase_index: 0,
					phase_name: "implementation",
					chain_id: "ch1",
				},
			],
			chains: [{ chain_id: "ch1", collab_id: "c1" }],
		});
		h.stub.writeAutoRuns(
			answers([runIn(h.repo, { id: runId("a1"), name: "unseen" })]),
		);
		await launch(h, { PHINGOO_WHISPER_POLL_MS: "1000" });
		await expect(h.page.getByRole("button", { name: "Browse" })).toBeVisible();
		// A toast leaves after a few seconds, so each one is noted as it comes.
		await h.page.evaluate(() => {
			const seen: string[] = [];
			(window as unknown as { seenToasts: string[] }).seenToasts = seen;
			new MutationObserver(() => {
				for (const toast of document.querySelectorAll(".shell-toast")) {
					seen.push(toast.textContent ?? "");
				}
			}).observe(document.body, { childList: true, subtree: true });
		});
		await openRepo(h);
		const workflow = sessionNav(h.page).locator(".workflow-row");
		await expect(workflow).toBeVisible({ timeout: 30_000 });

		await openRunsTab(h.page);
		await expect(dashboard(h.page)).toContainText(
			"This view needs a newer whisper",
		);
		await expect(dashboard(h.page)).toContainText("0.6.0-stub");
		await expect(dashboard(h.page).locator("[data-run-id]")).toHaveCount(0);
		await closeInsights(h.page);

		await expect(workflow).toBeVisible();
		await expect(sessionNav(h.page).locator(".run-card")).toHaveCount(0);
		await expect(autoRunRow(h.page, "feature-a")).toHaveCount(0);
		expect(h.stub.autoRunInvocations()).toEqual([]);
		expect(
			await h.page.evaluate(
				() => (window as unknown as { seenToasts: string[] }).seenToasts,
			),
		).toEqual([]);
	});

	test("the plugins panel opens above the runs tab", async () => {
		h = setUp({ enabled: false });
		const run = runIn(h.repo, { id: runId("a1"), name: "behind-the-switch" });
		h.stub.writeAutoRuns(answers([run]));
		await launch(h);
		await openRepo(h);
		await openRunsTab(h.page);
		await expect(dashboard(h.page)).toContainText("The whisper plugin is off");

		await dashboard(h.page)
			.getByRole("button", { name: "open plugins" })
			.click();
		const card = h.page.locator('[data-plugin-id="whisper"]');
		// The click fails if anything is drawn over the switch.
		await card.getByRole("switch").click();
		await expect(card.locator(".plugin-chip")).toContainText(/on/);
		await h.page.keyboard.press("Escape");
		await expect(card).toHaveCount(0);
		await expectBoard(h.page, [run.id]);
		// The button that opened the panel is gone, and the focus with it.
		await h.page.keyboard.press("Escape");
		await expect(dashboard(h.page)).toHaveCount(0);
	});

	test("the detached window shows the runs tab", async () => {
		h = setUp();
		const marked = join(h.repo.repoPath, ".worktrees", "feature-b");
		git(h.repo.repoPath, "worktree", "add", "-b", "feature-b", marked);
		await launch(h);
		const mainTerminal = await openRepo(h);
		await selectSession(h.page, featureSessionButton(h.page));
		const supervising = await visibleTerminalSessionId(h.page);
		expect(supervising).not.toBe(mainTerminal);
		await selectSession(h.page, mainSessionButton(h.page));

		const supervised = runIn(h.repo, {
			id: runId("a1"),
			name: "supervised",
			worktree: join(h.repo.repoPath, ".worktrees", "gone"),
			supervisor: terminalOrigin(supervising),
		});
		const unattended = runIn(h.repo, {
			id: runId("b2"),
			name: "unattended",
			worktree: realpathSync(marked),
		});
		h.stub.writeAutoRuns(answers([supervised, unattended]));

		await openRunsTab(h.page);
		const opened = h.app!.waitForEvent("window");
		await dashboard(h.page).getByTitle("Detach into its own window").click();
		const detached = await opened;
		await expect(dashboard(h.page)).toHaveCount(0);
		await showRunsTab(detached);
		await expectBoard(detached, [supervised.id, unattended.id]);
		await boardRow(detached, supervised.id).click();
		await expectRunViewOnScreen(detached);

		await autoRunRow(h.page, "feature-b").click();
		await expect(runView(detached).locator(".rv-name")).toHaveText(
			"unattended",
		);
		await expectRunViewOnScreen(detached);
		await expect(dashboard(h.page)).toHaveCount(0);
		await expect(mainSessionButton(h.page)).toHaveAttribute(
			"data-selected",
			"true",
		);

		await h.page.getByRole("button", { name: "Open note" }).click();
		const note = h.page.getByRole("textbox", { name: "Session note" });
		await note.fill("of the main session");
		await runView(detached).getByRole("button", { name: "‹ runs" }).click();
		await boardRow(detached, supervised.id).click();
		await runView(detached)
			.getByRole("button", {
				name: `go to ${basename(h.repo.repoPath)} · terminal`,
				exact: true,
			})
			.click();
		await expect(featureSessionButton(h.page)).toHaveAttribute(
			"data-selected",
			"true",
		);
		await expect(note).toHaveCount(0);
		await expectTerminalFocused(h.page, supervising, "from-the-window");
		await expect(dashboard(h.page)).toHaveCount(0);
	});

	test("a jump from the detached window waits until a dialog or a menu is closed", async () => {
		test.setTimeout(120_000);
		h = setUp();
		await launch(h);
		await openRepo(h);
		const main = mainSessionButton(h.page);
		const feature = featureSessionButton(h.page);
		await selectSession(h.page, feature);
		const supervising = await visibleTerminalSessionId(h.page);
		await selectSession(h.page, main);
		const goTo = await detachedGoTo(h, supervising);

		await h.page.getByRole("button", { name: "New session" }).click();
		const dialog = h.page.getByRole("dialog", { name: "New session" });
		const name = dialog.getByLabel("Name");
		await name.fill("half typed");
		const message = h.page.locator(".shell-toast").filter({
			hasText:
				"Could not go to the session. A dialog or a menu is open in the main window.",
		});
		// A message leaves after 4 seconds: a slow machine that misses it presses
		// again.
		const expectRefusalUnder = (held: Locator) =>
			expect(async () => {
				await held.focus();
				await goTo.click();
				await expect(message.last()).toBeVisible({ timeout: 3_000 });
				await expect(held).toBeFocused({ timeout: 1_000 });
				// Fails if the dialog, the menu or a backdrop is drawn over it.
				await message
					.last()
					.getByRole("button", { name: "dismiss" })
					.click({ timeout: 3_000 });
			}).toPass({ timeout: 45_000 });

		await expectRefusalUnder(name);
		await expect(name).toHaveValue("half typed");
		const behind = { includeHidden: true };
		await expect(mainSessionButton(h.page, behind)).toHaveAttribute(
			"data-selected",
			"true",
		);
		await expect(featureSessionButton(h.page, behind)).toHaveAttribute(
			"data-selected",
			"false",
		);

		await dialog.getByRole("button", { name: "Cancel" }).click();
		await expect(dialog).toHaveCount(0);
		await expect(main).toHaveAttribute("data-selected", "true");
		await expect(feature).toHaveAttribute("data-selected", "false");

		await h.page.getByRole("button", { name: "Presets" }).click();
		const menu = h.page.getByRole("menu");
		await expectRefusalUnder(menu.getByRole("menuitem").last());
		await h.page.keyboard.press("Escape");
		await expect(menu).toHaveCount(0);
		await expect(main).toHaveAttribute("data-selected", "true");
		await expect(feature).toHaveAttribute("data-selected", "false");
		await goTo.click();

		await expect(feature).toHaveAttribute("data-selected", "true");
		await expectTerminalFocused(h.page, supervising, "after-the-menu");
	});

	test("the detached window's count of completed runs follows capture", async () => {
		h = setUp();
		h.stub.writeAutoRuns(answers([]));
		await launch(h);
		await openRepo(h);
		const setCapture = (on: boolean) =>
			h.page.evaluate(
				(next) =>
					(
						window as unknown as {
							phingoo: {
								insights: { setEnabled(on: boolean): Promise<void> };
							};
						}
					).phingoo.insights.setEnabled(next),
				on,
			);
		await setCapture(true);

		await openRunsTab(h.page);
		const opened = h.app!.waitForEvent("window");
		await dashboard(h.page).getByTitle("Detach into its own window").click();
		const detached = await opened;
		await showRunsTab(detached);
		const count = dashboard(detached).getByText(/completed in the last 7 days/);
		await expect(count).toBeVisible();

		await setCapture(false);
		await expect(count).toHaveCount(0);
		await setCapture(true);
		await expect(count).toBeVisible();
	});

	test("a jump to a workspace that is not loaded selects its main session", async () => {
		h = setUp();
		const other = createSecondTestRepo();
		try {
			const env = saveWorkspaces(h, [h.repo, other]);
			const run = runIn(other, { id: runId("a1"), name: "elsewhere" });
			h.stub.writeAutoRuns(answers([run]));
			await launch(h, env);

			const name = basename(other.repoPath);
			const group = sessionNav(h.page).getByRole("group", { name });
			await expect(group).toContainText(
				"Open this workspace to load its worktree sessions.",
				{ timeout: 30_000 },
			);
			await openRunsTab(h.page);
			await boardRow(h.page, run.id).click();
			await runView(h.page)
				.getByRole("button", { name: `go to ${name}`, exact: true })
				.click();

			await expect(dashboard(h.page)).toHaveCount(0);
			await expect(
				group.getByRole("button", { name: / main$/i }),
			).toHaveAttribute("data-selected", "true");
		} finally {
			await closeApp(h.app);
			h.app = undefined;
			other.cleanup();
		}
	});

	test("a jump finds the supervisor's terminal after its workspace has moved", async () => {
		h = setUp();
		await launch(h);
		await openRepo(h);
		await selectSession(h.page, featureSessionButton(h.page));
		const terminal = await visibleTerminalSessionId(h.page);
		await selectSession(h.page, mainSessionButton(h.page));

		h.repo = moveRepo(h.repo);
		await addWorkspaceByPath(h.page, h.repo.repoPath);
		const run = runIn(h.repo, {
			id: runId("a1"),
			name: "supervised-before-the-move",
			worktree: join(h.repo.repoPath, ".worktrees", "gone"),
			supervisor: terminalOrigin(terminal),
		});
		h.stub.writeAutoRuns(answers([run]));
		await openRunsTab(h.page);
		await expectBoard(h.page, [run.id]);
		await boardRow(h.page, run.id).click();
		await runView(h.page)
			.getByRole("button", { name: /^go to .* · terminal$/ })
			.click();

		await expect(dashboard(h.page)).toHaveCount(0);
		await expect(featureSessionButton(h.page)).toHaveAttribute(
			"data-selected",
			"true",
		);
		await expectTerminalFocused(h.page, terminal, "supervises-on");
	});

	test("a jump that cannot be carried out says so above insights", async () => {
		h = setUp();
		h.stub.writeAutoRuns(answers([]));
		await launch(h);
		await openRepo(h);
		await openRunsTab(h.page);

		await h.app!.evaluate(
			({ BrowserWindow }, [channel, target]) => {
				BrowserWindow.getAllWindows()[0]!.webContents.send(channel, target);
			},
			[
				AUTO_RUNS_ON_JUMP,
				{
					kind: "terminal",
					workspaceId: "workspace:gone",
					terminalSessionId: "gone",
				} satisfies AutoRunJump,
			] as const,
		);

		// The trial click needs it to lie on top.
		await h.page
			.getByText("Could not go to the session.")
			.click({ trial: true });
		await expect(dashboard(h.page)).toBeVisible();
	});

	test("a jump to a floating shell that lost its pane in a reload says so and changes nothing", async () => {
		h = setUp();
		await launch(h, saveWorkspaces(h, [h.repo]));
		const state = join(h.stub.userDataDir, "workspace-state.json");
		const savedSelection = () =>
			JSON.parse(readFileSync(state, "utf8")).workspaces[0].snapshot
				.selectedWorktreeId;
		await selectSession(h.page, featureSessionButton(h.page));
		await expect.poll(savedSelection).toBe(h.repo.worktreePath);

		const floating = await startFloatingShell(h.page);
		await selectSession(h.page, mainSessionButton(h.page));
		// The reload finds what was saved by then.
		await expect.poll(savedSelection).toBe(h.repo.repoPath);

		await h.page.reload();
		await expect(mainSessionButton(h.page)).toHaveAttribute(
			"data-selected",
			"true",
			{ timeout: 30_000 },
		);
		const run = runIn(h.repo, {
			id: runId("a1"),
			name: "supervised-without-a-pane",
			worktree: join(h.repo.repoPath, ".worktrees", "gone"),
			supervisor: terminalOrigin(floating),
		});
		h.stub.writeAutoRuns(answers([run]));
		await openRunsTab(h.page);
		await expectBoard(h.page, [run.id]);
		await boardRow(h.page, run.id).click();
		await runView(h.page)
			.getByRole("button", { name: /^go to .* · terminal$/ })
			.click();

		await expect(
			h.page.getByText(
				"Could not go to the session. Its terminal runs without a pane.",
			),
		).toBeVisible();
		await expect(runView(h.page)).toBeVisible();
		await expect(mainSessionButton(h.page)).toHaveAttribute(
			"data-selected",
			"true",
		);
		expect(await runningTerminals(h.page)).toContain(floating);
	});

	test("a jump whose terminal exits while the operator is asked about edits says so and starts nothing", async () => {
		h = setUp();
		const ran = join(h.home, "saved-command-ran");
		const timesRun = () =>
			existsSync(ran) ? readFileSync(ran, "utf8").split("\n").length - 1 : 0;
		const pane = savedPane("supervisor", `echo ran >> '${ran}'`);
		await launch(h, saveWorkspaces(h, [h.repo], [pane]));
		const main = mainSessionButton(h.page);
		const feature = featureSessionButton(h.page);
		await selectSession(h.page, feature);
		await expect.poll(timesRun).toBe(1);
		const supervisor = await visibleTerminalSessionId(h.page);
		await selectSession(h.page, main);
		// The reload finds what was saved by then.
		await expect
			.poll(() => savedSelection(h))
			.toEqual({ selected: h.repo.repoPath, inFeature: [supervisor] });

		// The feature session is not opened again, while its terminal runs on.
		await h.page.reload();
		await expect(main).toHaveAttribute("data-selected", "true", {
			timeout: 30_000,
		});
		await visibleTerminalSessionId(h.page);
		await ensureReviewRailOpen(h.page);
		await h.page.getByRole("tab", { name: "Files" }).click();
		await h.page
			.locator(".shell-list__item--tree")
			.filter({ hasText: /^README\.md/ })
			.click();
		await inViewer(h.page, "button").getByText("Source").click();
		await h.page.locator(".monaco-editor .view-lines").first().click();
		await h.page.keyboard.type("unsaved");
		await expect(h.page.getByTestId("editor-dirty-bar")).toBeVisible();

		const run = runIn(h.repo, {
			id: runId("a1"),
			name: "supervisor-that-exits",
			worktree: join(h.repo.repoPath, ".worktrees", "gone"),
			supervisor: terminalOrigin(supervisor),
		});
		h.stub.writeAutoRuns(answers([run]));
		await openRunsTab(h.page);
		await expectBoard(h.page, [run.id]);
		await boardRow(h.page, run.id).click();
		await runView(h.page)
			.getByRole("button", { name: /^go to .* · terminal$/ })
			.click();
		const question = h.page.getByRole("heading", { name: /unsaved changes/i });
		await expect(question).toBeVisible();

		const others = (await runningTerminals(h.page)).filter(
			(id) => id !== supervisor,
		);
		await h.page.evaluate(
			(id) => (window as unknown as BridgeWindow).phingoo.terminals.stop(id),
			supervisor,
		);
		// The exit is sent to the window before the answer that lacks the terminal.
		await expect.poll(() => runningTerminals(h.page)).toEqual(others);
		await h.page.getByRole("button", { name: "Discard", exact: true }).click();

		await expect(
			h.page.getByText(
				"Could not go to the session. Its terminal is not there any more.",
			),
		).toBeVisible();
		await expect(question).toHaveCount(0);
		await expect(runView(h.page)).toBeVisible();
		await expect(main).toHaveAttribute("data-selected", "true");
		await expect(feature).toHaveAttribute("data-selected", "false");
		// A shell that was started for the session would be listed by now.
		expect(await runningTerminals(h.page)).toEqual(others);
		expect(timesRun()).toBe(1);
	});

	test("what is typed after a jump stays when another shell of the session comes up", async () => {
		test.setTimeout(120_000);
		h = setUp();
		const panes = [savedPane("supervisor"), savedPane("sibling")];
		await launch(h, saveWorkspaces(h, [h.repo], panes));
		const main = mainSessionButton(h.page);
		const feature = featureSessionButton(h.page);
		await selectSession(h.page, feature);
		await expect
			.poll(() => savedSelection(h).inFeature, { timeout: 15_000 })
			.toEqual([expect.any(String), expect.any(String)]);
		const [supervisor, sibling] = savedSelection(h).inFeature;
		await selectSession(h.page, main);
		// The reload finds what was saved by then.
		await expect
			.poll(() => savedSelection(h).selected, { timeout: 15_000 })
			.toBe(h.repo.repoPath);

		// The feature session is not opened again, while its terminals run on.
		await h.page.reload();
		await expect(main).toHaveAttribute("data-selected", "true", {
			timeout: 30_000,
		});
		await visibleTerminalSessionId(h.page);
		await setWorkAreaWidth(h.app!, h.page, NARROW_WORK_AREA);
		await h.page.evaluate(
			(id) => (window as unknown as BridgeWindow).phingoo.terminals.stop(id),
			sibling,
		);
		await expect.poll(() => runningTerminals(h.page)).not.toContain(sibling);
		const before = await runningTerminals(h.page);
		expect(before).toContain(supervisor);

		const goTo = await detachedGoTo(h, supervisor);

		const creations = await holdIpc(h.app!, "terminals:create");
		await goTo.click();
		await expect(feature).toHaveAttribute("data-selected", "true");
		await expectTerminalFocused(h.page, supervisor, "while-it-is-held");
		await expect.poll(creations.waiting).toBe(1);

		await ensureReviewRailOpen(h.page);
		await expectPresentation(h.page, "forced-full");
		await typeInNotes(h.page, "typed-meanwhile");
		const expectTextKept = async () => {
			await expectUnsaved(h.page, "typed-meanwhile");
			await expect(feature).toHaveAttribute("data-selected", "true");
		};
		await expectTextKept();

		const started = async () =>
			(await runningTerminals(h.page)).filter((id) => !before.includes(id));
		expect(await started()).toEqual([]);
		await creations.release();
		await expect.poll(started).toHaveLength(1);
		// Saved only once the window has given the new shell to its pane.
		await expect
			.poll(() => savedSelection(h).inFeature, { timeout: 15_000 })
			.toEqual([supervisor, ...(await started())]);
		await expectTextKept();

		await goTo.click();
		await cancelUnsavedQuestion(h.page);
		await expectTextKept();
	});

	test("a queued agent that starts after a jump leaves what was typed since", async () => {
		test.setTimeout(120_000);
		h = setUp();
		await launch(h, { ...saveWorkspaces(h, [h.repo]), ...fakeAgents(h) });
		const feature = featureSessionButton(h.page);
		await selectSession(h.page, feature);
		await expect(h.page.getByTestId("collab-status-pill")).toBeVisible({
			timeout: 30_000,
		});
		await setWorkAreaWidth(h.app!, h.page, NARROW_WORK_AREA);
		await h.page.clock.install();
		const supervisor = await startFloatingShell(h.page);
		const goTo = await detachedGoTo(h, supervisor);

		await h.page.getByTestId("agent-launch-claude").click();
		await expectLine(
			h.page,
			await visibleTerminalSessionId(h.page),
			"started whisper",
		);
		// However slow the machine is, the queued one cannot come before the text.
		const creations = await holdIpc(h.app!, "terminals:create");
		await h.page.getByTestId("agent-launch-codex").click();
		await expect(h.page.getByTestId("agent-queued-codex")).toBeVisible();
		await goTo.click();
		await expectTerminalFocused(h.page, supervisor, "arrived");
		await typeInNotesAndReturn(h.page, supervisor);

		await h.page.clock.fastForward(MOUNT_PENDING_TIMEOUT_MS);
		await expect.poll(creations.waiting).toBe(1);
		const late = await releaseShell(h.page, creations);
		await expectLine(h.page, late, "started codex");
		await expectNothingLost(h.page, supervisor);
		await expect(feature).toHaveAttribute("data-selected", "true");
	});

	test("a first shell that starts after a jump leaves what was typed since", async () => {
		test.setTimeout(120_000);
		h = setUp();
		const other = createSecondTestRepo();
		try {
			await launch(h);
			await openRepo(h);
			const feature = sessionNav(h.page)
				.getByRole("group", { name: basename(h.repo.repoPath) })
				.getByRole("button", { name: /feature-a/i });
			await selectSession(h.page, feature);
			await visibleTerminalSessionId(h.page);
			const supervisor = await startFloatingShell(h.page);
			const closeDocked = h.page.getByTestId("slot-close-0");
			await closeDocked.click();
			await h.page.getByRole("button", { name: "Close", exact: true }).click();
			await expect(closeDocked).toHaveCount(0);
			// A session that has lost its last docked shell starts one again only
			// once another workspace has been loaded.
			await addWorkspaceByPath(h.page, other.repoPath);
			await expect(feature).toHaveAttribute("data-selected", "false");
			await visibleTerminalSessionId(h.page);
			await setWorkAreaWidth(h.app!, h.page, NARROW_WORK_AREA);
			const goTo = await detachedGoTo(h, supervisor);

			const creations = await holdIpc(h.app!, "terminals:create");
			await goTo.click();
			await expect(feature).toHaveAttribute("data-selected", "true");
			await expectTerminalFocused(h.page, supervisor, "arrived");
			await expect.poll(creations.waiting).toBe(1);
			await typeInNotesAndReturn(h.page, supervisor);

			await releaseShell(h.page, creations);
			await expectNothingLost(h.page, supervisor);
			await expect(feature).toHaveAttribute("data-selected", "true");
		} finally {
			await closeApp(h.app);
			h.app = undefined;
			other.cleanup();
		}
	});

	test("a jump whose only session has just exited says so above insights", async () => {
		h = setUp();
		await launch(h);
		const terminal = await openRepo(h);
		const run = runIn(h.repo, {
			id: runId("a1"),
			name: "outside-every-workspace",
			repoRoot: "/nowhere",
			worktree: "/nowhere/.worktrees/a",
			supervisor: terminalOrigin(terminal),
		});
		h.stub.writeAutoRuns(answers([run]));
		await openRunsTab(h.page);
		await expectBoard(h.page, [run.id]);
		await boardRow(h.page, run.id).click();
		const goTo = runView(h.page).getByRole("button", {
			name: /^go to .* · terminal$/,
		});
		await expect(goTo).toBeEnabled();

		// Pressed as the exit is announced: no reading that knows of it can have
		// reached the window before.
		const wasEnabled = await goTo.evaluate(
			(button, id) =>
				new Promise<boolean>((resolve) => {
					const { terminals } = (window as unknown as BridgeWindow).phingoo;
					terminals.onExit(({ sessionId }) => {
						if (sessionId !== id) return;
						resolve(!(button as HTMLButtonElement).disabled);
						(button as HTMLButtonElement).click();
					});
					void terminals.stop(id);
				}),
			terminal,
		);

		expect(wasEnabled).toBe(true);
		// The trial click needs it to lie on top.
		await h.page
			.getByText(
				"Could not go to the session. There is no session to go to any more.",
			)
			.click({ trial: true });
		await expect(runView(h.page)).toBeVisible();
		await expect(
			runView(h.page).getByRole("button", { name: "no session to go to" }),
		).toBeDisabled({ timeout: 20_000 });
	});

	test("a canceled jump leaves insights and the selection as they were", async () => {
		h = setUp();
		await launch(h);
		const mainTerminal = await openRepo(h);
		const run = runIn(h.repo, {
			id: runId("a1"),
			name: "canceled-jump",
			worktree: h.repo.repoPath,
			supervisor: terminalOrigin(mainTerminal),
		});
		h.stub.writeAutoRuns(answers([run]));
		const feature = featureSessionButton(h.page);
		await selectSession(h.page, feature);
		await ensureReviewRailOpen(h.page);
		await typeInNotes(h.page, "unsaved");

		await openRunsTab(h.page);
		await expectBoard(h.page, [run.id]);
		await boardRow(h.page, run.id).click();
		await runView(h.page)
			.getByRole("button", { name: /^go to .* · terminal$/ })
			.click();
		await cancelUnsavedQuestion(h.page);

		await expect(runView(h.page)).toBeVisible();
		await expect(feature).toHaveAttribute("data-selected", "true");
		await expect(mainSessionButton(h.page)).toHaveAttribute(
			"data-selected",
			"false",
		);
	});

	test("reads the app's root, not the one whisper env reports", async () => {
		h = setUp();
		const other = realpathSync(
			mkdtempSync(join(tmpdir(), "ofa-ar-other-root-")),
		);
		try {
			const own = runIn(h.repo, { id: runId("a1"), name: "in-the-app-root" });
			const foreign = runIn(h.repo, { id: runId("b2"), name: "in-the-other" });
			h.stub.writeAutoRuns(answers([own]));
			h.stub.writeAutoRuns(answers([foreign]), other);
			await launch(h, {
				WHISPER_STUB_STATE_ROOT: other,
				AI_WHISPER_STATE_ROOT: other,
			});
			await openRepo(h);
			await openRunsTab(h.page);
			await expectBoard(h.page, [own.id]);
			await expect(dashboard(h.page).locator(".idb-foot")).toContainText(
				`live from whisper at ${h.stub.stateRoot}`,
			);
			await boardRow(h.page, own.id).click();
			await expect(runView(h.page).locator(".tlp")).toBeVisible();

			const calls = h.stub.autoRunInvocations();
			expect(calls.map((call) => call.argv[1])).toEqual(
				expect.arrayContaining(["list", "show"]),
			);
			expect([...new Set(calls.map((call) => call.stateRoot))]).toEqual([
				h.stub.stateRoot,
			]);
		} finally {
			rmSync(other, { recursive: true, force: true });
		}
	});

	test("the board works on after a quit that was canceled", async () => {
		h = setUp();
		const before = runIn(h.repo, { id: runId("a1"), name: "before" });
		const after = runIn(h.repo, { id: runId("b2"), name: "after" });
		h.stub.writeAutoRuns(answers([before]));
		await launch(h);
		const { page } = h;
		await openRepo(h);
		await openViewerInMode(page, "files");
		await ensureReviewRailOpen(page);
		await page
			.locator(".shell-list__item--tree")
			.filter({ hasText: /^README\.md/ })
			.click();
		await page.getByRole("button", { name: "Source" }).click();
		await page.locator(".monaco-editor .view-lines").first().click();
		await page.keyboard.type("unsaved ");
		await expect(page.getByTestId("editor-dirty-bar")).toBeVisible();

		await h.app!.evaluate(({ app }) => app.quit());
		const dialog = page.getByRole("dialog", { name: "Unsaved changes" });
		await dialog.getByRole("button", { name: "Cancel" }).click();
		await expect(dialog).toHaveCount(0);

		await openRunsTab(page);
		await expectBoard(page, [before.id]);
		h.stub.writeAutoRuns(answers([before, after]));
		await page.evaluate(() =>
			(window as unknown as BridgeWindow).phingoo.autoRuns.refresh(),
		);
		await expect(boardRow(page, after.id)).toBeVisible({ timeout: 5_000 });
		await boardRow(page, after.id).click();
		await expect(runView(page).locator(".tlp")).toBeVisible();

		await page.evaluate(() =>
			(window as unknown as BridgeWindow).phingoo.plugins.setEnabled(
				"whisper",
				false,
			),
		);
		await expect(dashboard(page)).toContainText("The whisper plugin is");
	});

	for (const [name, quit] of QUITS) {
		test(`${name} ends the app and every process it started`, async () => {
			h = setUp();
			const run = runIn(h.repo, { id: runId("a1"), name: "slow" });
			h.stub.writeAutoRuns(answers([run], { showDelayMs: 20_000 }));
			await launch(h);
			await openRepo(h);
			await openRunsTab(h.page);
			await boardRow(h.page, run.id).click();
			await expect
				.poll(() => h.stub.autoRunInvocations().map(({ argv }) => argv[1]))
				.toContain("show");
			const main = h.app!.process();
			const started = descendantsOf(main.pid!);
			expect(started.join("\n")).toContain(`auto-run show ${run.id}`);

			const ended = new Promise((resolve) => main.once("exit", resolve));
			await quit(h.app!);
			expect(await ended).toBe(0);
			h.app = undefined;
			await expect
				.poll(() => started.filter((line) => isRunning(Number.parseInt(line))))
				.toEqual([]);
		});
	}
});

// One app for the four steps of the jump: the runs name the ids of its
// terminals, so each launch would cost a poll before the board has them. Every
// test selects its own starting session and opens the overlay itself.
test.describe("auto-runs jump", () => {
	let h: Harness;
	let workspaceName: string;
	let mainTerminal: string;
	let featureTerminal: string;
	const runs = {
		supervised: runId("a1"),
		started: runId("b2"),
		abandoned: runId("c3"),
		nowhere: runId("d4"),
	};

	test.beforeAll(async () => {
		h = setUp();
		await launch(h);
		// A blurred app never starts its periodic refresh, whose reads of the git
		// summary could fall in with the one that a test holds.
		await expect(h.page.getByRole("button", { name: "Browse" })).toBeVisible();
		await h.page.evaluate(() => window.dispatchEvent(new Event("blur")));
		mainTerminal = await openRepo(h);
		// Wide enough for a viewer to sit beside the terminals.
		await setWorkAreaWidth(h.app!, h.page, WIDE_WORK_AREA);
		await selectSession(h.page, featureSessionButton(h.page));
		featureTerminal = await visibleTerminalSessionId(h.page);
		workspaceName = basename(h.repo.repoPath);

		// None of these sits on a worktree, so no sidebar row is marked and every
		// row still selects its session.
		const unplaced = join(h.repo.repoPath, ".worktrees", "gone");
		const closed = terminalOrigin("closed-terminal");
		const run = (id: string, over: Partial<AutoRun>) =>
			runIn(h.repo, { id, name: id, worktree: unplaced, ...over });
		h.stub.writeAutoRuns(
			answers([
				run(runs.supervised, {
					supervisor: terminalOrigin(featureTerminal),
					startedBy: terminalOrigin(mainTerminal),
				}),
				run(runs.started, {
					supervisor: closed,
					startedBy: terminalOrigin(featureTerminal),
				}),
				run(runs.abandoned, { supervisor: closed, startedBy: closed }),
				run(runs.nowhere, {
					supervisor: closed,
					startedBy: closed,
					repoRoot: join(h.home, "outside"),
					worktree: join(h.home, "outside", "worktree"),
				}),
			]),
		);
		await openRunsTab(h.page);
		await expectBoard(h.page, Object.values(runs));
		await closeInsights(h.page);
	});

	test.afterAll(async () => {
		await tearDown(h);
	});

	async function jumpButton(
		startOn: ReturnType<typeof mainSessionButton>,
		id: string,
		label: string,
	) {
		await closeInsights(h.page);
		await selectSession(h.page, startOn);
		await openRunsTab(h.page);
		await boardRow(h.page, id).click();
		const button = runView(h.page).locator(".rv-top .idb-act.primary");
		await expect(button).toHaveText(label);
		return button;
	}

	test("the jump focuses the supervisor's terminal", async () => {
		await closeInsights(h.page);
		await selectSession(h.page, featureSessionButton(h.page));
		await openViewer(h.page);
		await fullToggle(h.page).click();
		await expectPresentation(h.page, "full");

		const button = await jumpButton(
			mainSessionButton(h.page),
			runs.supervised,
			`go to ${workspaceName} · terminal`,
		);
		await button.click();

		await expect(dashboard(h.page)).toHaveCount(0);
		await expect(featureSessionButton(h.page)).toHaveAttribute(
			"data-selected",
			"true",
		);
		await expectPresentation(h.page, "split");
		await expectTerminalFocused(h.page, featureTerminal, "at-the-supervisor");
		await ensureViewerClosed(h.page);
	});

	test("with the supervisor's terminal closed the jump goes to the starter's", async () => {
		const button = await jumpButton(
			mainSessionButton(h.page),
			runs.started,
			`go to ${workspaceName} · terminal (started it)`,
		);
		await button.click();

		await expect(dashboard(h.page)).toHaveCount(0);
		await expect(featureSessionButton(h.page)).toHaveAttribute(
			"data-selected",
			"true",
		);
		await expectTerminalFocused(h.page, featureTerminal, "at-the-starter");
	});

	test("with both closed the jump selects the workspace's main session", async () => {
		const button = await jumpButton(
			featureSessionButton(h.page),
			runs.abandoned,
			`go to ${workspaceName}`,
		);
		await button.click();

		await expect(dashboard(h.page)).toHaveCount(0);
		await expect(mainSessionButton(h.page)).toHaveAttribute(
			"data-selected",
			"true",
		);
	});

	test("with nowhere to go the jump is disabled", async () => {
		const button = await jumpButton(
			featureSessionButton(h.page),
			runs.nowhere,
			"no session to go to",
		);
		await expect(button).toBeDisabled();
		await expect(runView(h.page)).toBeVisible();
		await expect(featureSessionButton(h.page)).toHaveAttribute(
			"data-selected",
			"true",
		);
	});

	test("a link pressed before the jump does not cover the terminal on a window narrowed since", async () => {
		test.setTimeout(120_000);
		const link = "src/index.ts";
		await closeInsights(h.page);
		await selectSession(h.page, featureSessionButton(h.page));
		await ensureViewerClosed(h.page);
		await setWorkAreaWidth(h.app!, h.page, WIDE_WORK_AREA);
		await h.page
			.locator(`[data-terminal-session-id="${featureTerminal}"] .xterm`)
			.click();
		await expectTerminalFocused(h.page, featureTerminal, link);
		await hoverTerminalText(h.page, featureTerminal, link);
		await expect
			.poll(() => terminalUnderlineAt(h.page, featureTerminal, link))
			.toBe(true);
		const changed = h.page.getByTestId("review-chipbar-files");
		await expect(changed).toHaveText(/^\d+ changed$/);
		const before = await changed.innerText();

		const summaries = await holdIpc(h.app!, "git:readSummary");
		await modClickTerminalText(h.page, featureTerminal, link);
		await expect.poll(summaries.waiting).toBe(1);
		await setWorkAreaWidth(h.app!, h.page, NARROW_WORK_AREA);
		const button = await jumpButton(
			featureSessionButton(h.page),
			runs.supervised,
			`go to ${workspaceName} · terminal`,
		);
		await button.click();
		await expect(dashboard(h.page)).toHaveCount(0);
		await expectTerminalFocused(h.page, featureTerminal, "before-the-answer");
		await expectPresentation(h.page, "closed");

		// Only the held answer can bring the count of this file, in the step that
		// would open the view. An open view takes the place of the count.
		writeFileSync(join(h.repo.worktreePath, "late.txt"), "late\n");
		expect(await summaries.waiting()).toBe(1);
		await summaries.release();
		await expect(
			changed.filter({ hasNotText: before }).or(viewerLocator(h.page)),
		).toBeVisible();
		await expectPresentation(h.page, "closed");
		await expectTerminalFocused(h.page, featureTerminal, "after-the-answer");
	});
});
