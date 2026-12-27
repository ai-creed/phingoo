import { beforeEach, describe, expect, it } from "vitest";
import { AUTO_RUNS_ON_JUMP } from "../../../shared/contracts/auto-runs";
import type { AutoRun } from "../../../shared/models/auto-run";
import type { PersistedSavedWorkspace } from "../../../shared/models/persisted-workspace-state";
import { buildSavedWorkspace } from "../../../src/features/workspace/logic/workspace-persistence";
import { renderApp } from "../helpers/app-hooks";
import { fromTerminal } from "../helpers/auto-runs-main";
import { backend, desktopClient } from "../helpers/fake-desktop";
import { editor, useFakeEditor } from "../helpers/fake-editor";
import {
	dormantWorkspace,
	loadedWorkspace,
	savedWithTerminals,
	worktree,
} from "../helpers/saved-workspace";

const A = "workspace:A";
const B = "workspace:B";
const MAIN_A = "/repos/A";
const [MAIN, LINKED] = ["/repos/B", "/repos/B/.worktrees/f"];
const [NEW_MAIN, NEW_LINKED] = ["/new/B", "/new/B/.worktrees/f"];

const list = (...ids: string[]) =>
	ids.map((id, index) => worktree(id, index === 0));

beforeEach(() => {
	backend.reset();
	editor.reset();
	editor.workspaceId = A;
	backend.folders = { [MAIN_A]: A, [MAIN]: B };
	backend.worktrees = { [A]: list(MAIN_A), [B]: list(MAIN, LINKED) };
});

const savedAt = (main: string, linked: string) =>
	savedWithTerminals(B, main, [main, linked], main);

/** A is on the screen, B in the sidebar. */
const start = (saved: PersistedSavedWorkspace = savedAt(MAIN, LINKED)) =>
	renderApp(
		[loadedWorkspace(A, backend.worktrees[A]), dormantWorkspace(saved)],
		{ useAlso: (workspaces) => void useFakeEditor(workspaces) },
	);
type App = ReturnType<typeof start>;

const renameFolder = () => {
	backend.folders = { [MAIN_A]: A, [NEW_MAIN]: B };
	backend.worktrees[B] = list(NEW_MAIN, NEW_LINKED);
};
const follow = async (app: App) => {
	renameFolder();
	await app.add(NEW_MAIN);
	await app.header(A);
};

/** A terminal that runs since before the window was reloaded. */
const runsIn = (worktreeId: string, id = "t-before") => {
	backend.running.set(id, { id, workspaceId: B, worktreeId });
	return id;
};
const nameIn = (saved: PersistedSavedWorkspace, terminalSessionId: string) => {
	const [process] = saved.snapshot.worktreeSessions[1].processSessions;
	process.terminalSessionId = terminalSessionId;
	return saved;
};

const addFloatingShell = async (app: App) => {
	const terminalSessionId = runsIn(LINKED, "t-floating");
	await app.dispatch(B, {
		type: "session/registerFloatingShell",
		worktreeId: LINKED,
		process: {
			...app.processes(B)[0],
			id: "floating",
			worktreeId: LINKED,
			terminalSessionId,
		},
	});
	return terminalSessionId;
};

/** Where the supervisor runs, always started in the linked worktree of B. */
const places: [string, () => Promise<{ app: App; terminal: string }>][] = [
	[
		"in an open session",
		async () => {
			const app = start();
			await app.header(B);
			await app.row(B, LINKED);
			const [terminal] = app.panes(B, LINKED);
			await app.header(A);
			return { app, terminal: terminal! };
		},
	],
	[
		"in a floating shell",
		async () => {
			const app = start();
			await app.header(B);
			await app.row(B, LINKED);
			const terminal = await addFloatingShell(app);
			await app.header(A);
			return { app, terminal };
		},
	],
	[
		"in a session that is not opened yet",
		async () => {
			const terminal = runsIn(LINKED);
			const app = start(nameIn(savedAt(MAIN, LINKED), terminal));
			await app.hydrate(B);
			return { app, terminal };
		},
	],
];

const expectSupervisor = (app: App, linked: string, terminal: string) => {
	expect(app.active()).toBe(B);
	expect(app.state(B)?.selectedWorktreeId).toBe(linked);
	expect(
		app.processes(B).find((pane) => pane.terminalSessionId === terminal),
	).toMatchObject({ worktreeId: linked });
	expect(app.jumped).toEqual([`focus ${terminal}`, "close the board"]);
	expect(app.failures).toEqual([]);
};
const expectNothingElse = (app: App) => {
	expect(app.active()).toBe(A);
	expect(app.state(A)?.selectedWorktreeId).toBe(MAIN_A);
	expect(app.jumped).toEqual([]);
	expect(editor.asked).toBe(0);
};

describe.each(places)("a supervisor %s", (_, run) => {
	it("is reached", async () => {
		const { app, terminal } = await run();
		await app.jumpToTerminal(terminal);
		expectSupervisor(app, LINKED, terminal);
	});

	it("is reached after its workspace has followed its folder", async () => {
		const { app, terminal } = await run();
		await follow(app);
		await app.jumpToTerminal(terminal);
		expectSupervisor(app, NEW_LINKED, terminal);
	});

	it("is reached when the folder moves while the operator is asked about edits", async () => {
		const { app, terminal } = await run();
		editor.hasEdits = true;
		await app.jumpToTerminal(terminal);
		expect(editor.asked).toBe(1);
		renameFolder();
		await app.add(NEW_MAIN);
		expect(app.active()).toBe(A);

		await app.does(() => editor.answer("proceed"));

		expectSupervisor(app, NEW_LINKED, terminal);
	});
});

describe("the window is reloaded after the workspace has followed its folder", () => {
	const reload = (app: App) => {
		const { rootPath } = app.entry(B).repository;
		const saved = buildSavedWorkspace(B, rootPath, null, app.state(B)!);
		app.unmount();
		return start(saved);
	};
	const [open, floating, unopened] = places;

	it.each([open, unopened])("a supervisor %s is reached", async (_, run) => {
		const { app, terminal } = await run();
		await follow(app);
		const reloaded = reload(app);

		await reloaded.jumpToTerminal(terminal);

		expectSupervisor(reloaded, NEW_LINKED, terminal);
	});

	it("one in a floating shell, which is not saved, is said to be gone", async () => {
		const { app, terminal } = await floating[1]();
		await follow(app);
		const reloaded = reload(app);

		await reloaded.jumpToTerminal(terminal);

		expectNothingElse(reloaded);
		expect(reloaded.failures).toHaveLength(1);
	});
});

const said = (reason: string) => [`Could not go to the session. ${reason}`];

describe("a floating shell that runs on after a reload of the window has no pane", () => {
	/** It is minimized, its viewer is in Full, and main is selected as B is saved. */
	const saveWithFloatingShell = async () => {
		const app = start();
		await app.header(B);
		await app.row(B, LINKED);
		const terminal = await addFloatingShell(app);
		for (const action of [
			{ type: "session/minimizeFloatingShell", processId: "floating" },
			{ type: "session/openViewer" },
			{ type: "session/setViewerFull", full: true },
		] as const) {
			await app.dispatch(B, { ...action, worktreeId: LINKED });
		}
		await app.row(B, MAIN);
		const [pane] = app.panes(B, MAIN);
		const saved = buildSavedWorkspace(B, MAIN, null, app.state(B)!);
		app.unmount();
		return { saved, terminal, inPane: pane! };
	};

	const windows: [string, (saved: PersistedSavedWorkspace) => Promise<App>][] =
		[
			[
				"on the screen",
				async (saved) => {
					editor.workspaceId = B;
					const app = renderApp([], {
						useAlso: (workspaces) => void useFakeEditor(workspaces),
					});
					await app.restore(saved);
					return app;
				},
			],
			[
				"loaded",
				async (saved) => {
					const app = start(saved);
					await app.hydrate(B);
					return app;
				},
			],
			["not loaded", async (saved) => start(saved)],
		];

	describe.each(windows)("its workspace is %s", (_, reload) => {
		it.each<[string, (terminal: string, inPane: string) => Partial<AutoRun>]>([
			["supervises", (terminal) => ({ supervisor: fromTerminal(terminal) })],
			[
				"supervises, and the starter and the main session could be reached",
				(terminal, inPane) => ({
					supervisor: fromTerminal(terminal),
					startedBy: fromTerminal(inPane),
					repoRoot: MAIN,
				}),
			],
			[
				"started the run",
				(terminal) => ({ startedBy: fromTerminal(terminal) }),
			],
		])("and it %s: nothing changes, and the reason is said", async (_, run) => {
			const { saved, terminal, inPane } = await saveWithFloatingShell();
			const app = await reload(saved);
			editor.hasEdits = true;
			const shown = app.active()!;
			const before = { shown: app.state(shown), of: app.state(B) };
			const board = await app.openBoard(run(terminal, inPane));

			await board.press();

			expect(backend.running.has(terminal)).toBe(true);
			expect(app.failures).toEqual(said("Its terminal runs without a pane."));
			expect(app.jumped).toEqual([]);
			expect(app.active()).toBe(shown);
			expect(app.state(shown)).toBe(before.shown);
			if (before.of) expect(app.state(B)).toBe(before.of);
			expect(editor.asked).toBe(0);
		});
	});

	it("the main window says so when the button is in the detached one", async () => {
		const { saved, terminal } = await saveWithFloatingShell();
		const app = start(saved);
		const board = await app.openBoard(
			{ supervisor: fromTerminal(terminal) },
			{ detached: true },
		);

		await board.press();

		expect(board.main.done).toContain("raise main");
		expect(app.failures).toEqual(said("Its terminal runs without a pane."));
		expect(board.said()).toBeUndefined();
		expectNothingElse(app);
	});
});

describe("a supervisor whose session is being opened", () => {
	/** B is loaded, and its linked worktree waits to be opened, with a terminal. */
	const unopened = async () => {
		const terminal = runsIn(LINKED);
		const app = start(nameIn(savedAt(MAIN, LINKED), terminal));
		const board = await app.openBoard({ supervisor: fromTerminal(terminal) });
		return { app, terminal, board };
	};

	it.each([
		["loaded", true],
		["not loaded", false],
	])(
		"is reached by two presses at once, its workspace is %s",
		async (_, isLoaded) => {
			const { app, terminal, board } = await unopened();
			if (isLoaded) await app.hydrate(B);

			await board.press(2);

			expect(app.failures).toEqual([]);
			expect(app.active()).toBe(B);
			expect(app.state(B)?.selectedWorktreeId).toBe(LINKED);
			expect(app.jumped.slice(-2)).toEqual([
				`focus ${terminal}`,
				"close the board",
			]);
		},
	);

	it("is reached by a press while its terminals are looked for", async () => {
		const { app, terminal, board } = await unopened();
		await app.header(B);
		backend.holds = ["list terminals"];
		await app.row(B, LINKED);
		await app.row(B, MAIN);

		await board.press();
		expect(app.jumped).toEqual([]);
		expect(app.failures).toEqual([]);
		await app.release();

		expectSupervisor(app, LINKED, terminal);
	});

	it("gives way to a row that is clicked while its terminals are looked for", async () => {
		const { app, board } = await unopened();
		await app.header(B);
		backend.holds = ["list terminals"];
		await app.row(B, LINKED);

		await board.press();
		await app.row(B, MAIN);
		await app.release();

		expect(app.state(B)?.selectedWorktreeId).toBe(MAIN);
		expect(app.jumped).toEqual([]);
		expect(app.failures).toEqual([]);
	});
});

describe("a supervisor that exits once the main process has answered", () => {
	const exitsThen = (
		{ main }: Awaited<ReturnType<App["openBoard"]>>,
		terminal: string,
	) => {
		const window = main.window!;
		const { send } = window;
		window.send = (channel, payload) => {
			if (channel === AUTO_RUNS_ON_JUMP) {
				void desktopClient.terminals.stop(terminal);
			}
			send(channel, payload);
		};
	};

	it("is still shown by its pane", async () => {
		const app = start();
		await app.header(B);
		await app.row(B, LINKED);
		const [terminal] = app.panes(B, LINKED);
		await app.header(A);
		const board = await app.openBoard({ supervisor: fromTerminal(terminal!) });
		exitsThen(board, terminal!);

		await board.press();

		expectSupervisor(app, LINKED, terminal!);
		expect(app.processes(B).map(({ status }) => status)).toContain("exited");
	});

	it("is said to be gone if its session opens with another terminal", async () => {
		const terminal = runsIn(LINKED);
		const app = start(nameIn(savedAt(MAIN, LINKED), terminal));
		const board = await app.openBoard({ supervisor: fromTerminal(terminal) });
		exitsThen(board, terminal);

		await board.press();

		expect(app.jumped).toEqual([]);
		expect(app.failures).toEqual(said("Its terminal is not there any more."));
	});
});

it("a supervisor whose pane is closed while the operator is asked about edits is said to be gone", async () => {
	const app = start();
	await app.header(B);
	await app.row(B, LINKED);
	const [terminal] = app.panes(B, LINKED);
	await app.header(A);
	editor.hasEdits = true;
	await app.jumpToTerminal(terminal!);
	expect(editor.asked).toBe(1);
	await app.dispatch(B, {
		type: "session/closeProcess",
		worktreeId: LINKED,
		processId: `p:${LINKED}`,
	});

	await app.does(() => editor.answer("proceed"));

	expect(app.active()).toBe(A);
	expect(app.jumped).toEqual([]);
	expect(app.failures).toEqual(said("Its terminal is not there any more."));
});

describe("a jump that cannot be carried out says so and changes nothing else", () => {
	beforeEach(() => {
		editor.hasEdits = true;
	});

	it.each([
		["not loaded", false],
		["loaded", true],
	])(
		"the worktree of the terminal was removed, its workspace is %s",
		async (_, isLoaded) => {
			const terminal = runsIn(LINKED);
			backend.worktrees[B] = list(MAIN);
			const app = start(nameIn(savedAt(MAIN, LINKED), terminal));
			if (isLoaded) await app.hydrate(B);

			await app.jumpToTerminal(terminal);

			expectNothingElse(app);
			expect(app.failures).toEqual(said("Its worktree is not there any more."));
		},
	);

	it("the window does not know the workspace, as after a clean start", async () => {
		const app = start();

		await app.jump("fallback");

		expectNothingElse(app);
		expect(app.failures).toEqual(
			said("Its workspace is not open in this window."),
		);
	});

	it.each<[string, (app: App) => Promise<void>]>([
		["to its main session", (app) => app.jump(B)],
		["to a terminal", (app) => app.jumpToTerminal(runsIn(LINKED))],
	])("the folder of the workspace is gone, %s", async (_, jump) => {
		const app = start();
		delete backend.folders[MAIN];

		await jump(app);

		expectNothingElse(app);
		expect(app.failures).toEqual(said(`no repository at ${MAIN}`));
	});

	it("and says nothing when the operator cancels", async () => {
		const app = start();
		await app.jump(B);
		expect(editor.asked).toBe(1);

		await app.does(() => editor.answer("cancel"));

		expect(app.active()).toBe(A);
		expect(app.jumped).toEqual([]);
		expect(app.failures).toEqual([]);
	});
});
