import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { AUTO_RUNS_ON_JUMP } from "../../../shared/contracts/auto-runs";
import type { AutoRun } from "../../../shared/models/auto-run";
import type { PersistedSavedWorkspace } from "../../../shared/models/persisted-workspace-state";
import { buildSavedWorkspace } from "../../../src/features/workspace/logic/workspace-persistence";
import { COMPANION_MIN_SPLIT_WIDTH } from "../../../src/features/review/logic/companion-layout";
import { renderApp } from "../helpers/app-hooks";
import { fromTerminal, pushJump } from "../helpers/auto-runs-main";
import { changesNothing } from "../helpers/changes-nothing";
import { backend, exitTerminal } from "../helpers/fake-desktop";
import { editor, useFakeEditor } from "../helpers/fake-editor";
import {
	isAsked,
	monaco,
	press,
	readme,
	text,
	typeText,
	useFileView,
} from "../helpers/open-editor";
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
const start = (
	saved: PersistedSavedWorkspace = savedAt(MAIN, LINKED),
	workAreaWidth?: number,
) =>
	renderApp(
		[loadedWorkspace(A, backend.worktrees[A]), dormantWorkspace(saved)],
		{
			useAlso: (workspaces) => {
				useFakeEditor(workspaces);
				return useFileView(workspaces);
			},
			workAreaWidth,
		},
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

const GONE = "Its terminal is not there any more.";
const WITHOUT_PANE = "Its terminal runs without a pane.";

/** The jump ends with a message and nothing else. */
const expectRefusal = async (
	app: App,
	reason: string,
	jump: () => Promise<void>,
	{ questions = 0 } = {},
) => {
	await changesNothing(app, jump);
	expect(app.failures).toEqual([`Could not go to the session. ${reason}`]);
	expect(editor.asked).toBe(questions);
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

	it("one in a floating shell, which is not saved, is said to run without a pane", async () => {
		const { app, terminal } = await floating[1]();
		await follow(app);
		const reloaded = reload(app);

		await expectRefusal(reloaded, WITHOUT_PANE, () =>
			reloaded.jumpToTerminal(terminal),
		);
	});
});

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

			await expectRefusal(app, WITHOUT_PANE, board.press);

			expect(backend.running.has(terminal)).toBe(true);
			expect(app.state(shown)).toBe(before.shown);
			if (before.of) expect(app.state(B)).toBe(before.of);
		});
	});

	it("the main window says so when the button is in the detached one", async () => {
		const { saved, terminal } = await saveWithFloatingShell();
		const app = start(saved);
		const board = await app.openBoard(
			{ supervisor: fromTerminal(terminal) },
			{ detached: true },
		);

		await expectRefusal(app, WITHOUT_PANE, board.press);

		expect(board.main.done).toContain("raise main");
		expect(board.said()).toBeUndefined();
	});
});

/**
 * The supervisor runs in the linked worktree of B, which is not opened yet. In
 * front of its pane there can be one whose terminal has ended.
 */
const startUnopened = async ({
	isLoaded = false,
	hasEnded = false,
	workAreaWidth = undefined as number | undefined,
} = {}) => {
	const terminal = runsIn(LINKED);
	const saved = nameIn(savedAt(MAIN, LINKED), terminal);
	const session = saved.snapshot.worktreeSessions[1];
	const [pane] = session.processSessions;
	pane.command = "echo saved";
	if (hasEnded) {
		const ended = { id: "ended", terminalSessionId: "t-ended" };
		session.processSessions.unshift({ ...pane, ...ended });
		session.terminalLayoutId = "2-v";
		session.slotProcessIds = ["ended", pane.id];
	}
	const app = start(saved, workAreaWidth);
	if (isLoaded) await app.hydrate(B);
	const board = await app.openBoard({ supervisor: fromTerminal(terminal) });
	return { app, terminal, board };
};
type Unopened = Awaited<ReturnType<typeof startUnopened>>;
const loadedOrNot = [
	["loaded", true],
	["not loaded", false],
] as const;
/** What opens the supervisor's session; its other shells are held then. */
const openedBy: [string, (started: Unopened) => Promise<void>][] = [
	[
		"a jump",
		async ({ board }) => {
			backend.holds = ["create terminal"];
			await board.press();
		},
	],
	[
		"its row",
		async ({ app }) => {
			await app.header(B);
			backend.holds = ["create terminal"];
			await app.row(B, LINKED);
		},
	],
];

describe("a supervisor whose session is being opened", () => {
	it.each(loadedOrNot)(
		"is reached by two presses at once, its workspace is %s",
		async (_, isLoaded) => {
			const { app, terminal, board } = await startUnopened({ isLoaded });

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
		const { app, terminal, board } = await startUnopened();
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

	it("is reached once its terminals are found, not when the other shells have started", async () => {
		const { app, terminal, board } = await startUnopened({ hasEnded: true });
		await app.header(B);
		backend.holds = ["list terminals", "create terminal"];
		await app.row(B, LINKED);
		await board.press();
		expect(app.jumped).toEqual([]);

		await app.release();

		expect(backend.held.map(({ call }) => call)).toEqual(["create terminal"]);
		expectSupervisor(app, LINKED, terminal);
	});

	it("does not wait for the shells of another session", async () => {
		const { app, terminal, board } = await startUnopened();
		backend.holds = ["create terminal"];
		await app.header(B);
		expect(backend.held).toHaveLength(1);

		await board.press();

		expectSupervisor(app, LINKED, terminal);
	});

	it("gives way to a row that is clicked while its terminals are looked for", async () => {
		const { app, board } = await startUnopened();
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

describe("before a session is opened by a jump, it is looked up what runs there", () => {
	const lookUp = async (options?: Parameters<typeof startUnopened>[0]) => {
		const started = await startUnopened(options);
		backend.holds = ["list terminals"];
		await started.board.press();
		expect(backend.held).toHaveLength(1);
		return started;
	};

	it.each(loadedOrNot)(
		"if that fails the jump is refused, its workspace is %s",
		async (_, isLoaded) => {
			const { app, board } = await startUnopened({ isLoaded });
			editor.hasEdits = true;
			backend.fails = ["list terminals"];

			await expectRefusal(
				app,
				"The running terminals could not be listed.",
				board.press,
			);
		},
	);

	it("a session that is open already does not wait for that", async () => {
		const [[, open], [, floating]] = places;
		for (const run of [open, floating]) {
			const { app, terminal } = await run();
			backend.holds = ["list terminals"];
			await app.jumpToTerminal(terminal);
			expectSupervisor(app, LINKED, terminal);
			app.unmount();
			backend.holds = [];
		}
	});

	it("nor for that of another session", async () => {
		const { app } = await startUnopened();
		await app.header(B);
		const [inMain] = app.panes(B, MAIN);
		backend.holds = ["list terminals"];
		await app.row(B, LINKED);
		await app.header(A);

		await app.jumpToTerminal(inMain!);

		expectSupervisor(app, MAIN, inMain!);
	});

	it("text that is typed meanwhile is asked about", async () => {
		const { app, terminal } = await lookUp();
		editor.hasEdits = true;

		await changesNothing(app, () => app.release());
		expect(editor.asked).toBe(1);
		await app.does(() => editor.answer("proceed"));

		expectSupervisor(app, LINKED, terminal);
		expect(editor.lost).toBe(0);
	});

	it.each([
		["succeeds", []],
		["fails", ["list terminals" as const]],
	])(
		"a row that is clicked meanwhile wins, also if it %s",
		async (_, fails) => {
			const { app } = await lookUp({ isLoaded: true });
			backend.holds = [];
			await app.row(B, MAIN);
			backend.fails = fails;

			await changesNothing(app, () => app.release());

			expect(app.active()).toBe(B);
			expect(app.state(B)?.selectedWorktreeId).toBe(MAIN);
			expect(app.jumped).toEqual([]);
			expect(app.failures).toEqual([]);
		},
	);

	it("a jump to another terminal meanwhile wins", async () => {
		const { app, board } = await startUnopened();
		await app.header(B);
		const [other] = app.panes(B, MAIN);
		await app.header(A);
		backend.holds = ["list terminals"];
		await board.press();

		await app.jumpToTerminal(other!);
		await changesNothing(app, () => app.release());

		expectSupervisor(app, MAIN, other!);
	});

	it("a session that comes on the screen by itself meanwhile is waited for", async () => {
		const { app, terminal, board } = await startUnopened();
		await app.header(B);
		backend.holds = ["list terminals"];
		await board.press();
		await app.select(B, LINKED);

		await app.release();
		expect(app.failures).toEqual([]);
		await app.release();

		expectSupervisor(app, LINKED, terminal);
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
			if (channel === AUTO_RUNS_ON_JUMP) exitTerminal(terminal);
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

	describe.each(loadedOrNot)(
		"in a session that is not opened, its workspace is %s",
		(_, isLoaded) => {
			it.each([
				["no edits", false],
				["edits, which it does not ask about", true],
			])("is said to be gone, with %s", async (_, hasEdits) => {
				const { app, terminal, board } = await startUnopened({ isLoaded });
				editor.hasEdits = hasEdits;
				exitsThen(board, terminal);

				await expectRefusal(app, GONE, board.press);
			});

			it("is said to be gone if it exits while the terminals are looked up", async () => {
				const { app, terminal, board } = await startUnopened({ isLoaded });
				editor.hasEdits = true;
				backend.holds = ["list terminals"];

				await expectRefusal(app, GONE, async () => {
					await board.press();
					await app.does(() => exitTerminal(terminal));
					await app.release();
				});
			});

			it("is said to be gone if it exits while the operator is asked about edits", async () => {
				const { app, terminal, board } = await startUnopened({ isLoaded });
				editor.hasEdits = true;

				await expectRefusal(
					app,
					GONE,
					async () => {
						await board.press();
						await app.does(() => exitTerminal(terminal));
						await app.does(() => editor.answer("proceed"));
					},
					{ questions: 1 },
				);
			});
		},
	);

	it("is said to be gone if it exits while its workspace loads", async () => {
		const { app, terminal, board } = await startUnopened();
		editor.hasEdits = true;
		backend.holds = ["list worktrees"];

		await expectRefusal(app, GONE, async () => {
			await board.press();
			await app.does(() => exitTerminal(terminal));
			await app.release();
		});
	});

	it("is said to be gone if its row has opened the session with another terminal", async () => {
		const { app, terminal } = await startUnopened();
		exitTerminal(terminal);
		await app.header(B);
		await app.row(B, LINKED);
		const target = { workspaceId: B, terminalSessionId: terminal };

		await expectRefusal(app, GONE, () =>
			app.does(() => pushJump({ kind: "terminal", ...target })),
		);
	});

	it.each(openedBy)(
		"is shown as exited while %s still opens the other terminals of its session",
		async (_, open) => {
			const started = await startUnopened({ hasEnded: true });
			const { app, terminal } = started;
			await open(started);
			expect(backend.held).toHaveLength(1);

			await app.does(() => exitTerminal(terminal));
			const inOther = `t${backend.created.length}`;
			await app.release();

			expect(app.failures).toEqual([]);
			expect(app.state(B)?.selectedWorktreeId).toBe(LINKED);
			expect(app.panes(B, LINKED)).toEqual([inOther, terminal]);
			expect(app.state(B)?.processSessionsById[`p:${LINKED}`].status).toBe(
				"exited",
			);
			expect(backend.sent).toEqual([`${inOther}: echo saved`]);
		},
	);
});

describe("text in the file view of the supervisor's session, too narrow for both", () => {
	const NARROW = COMPANION_MIN_SPLIT_WIDTH - 1;
	const file = readme(LINKED);

	beforeEach(() => {
		backend.files = { [file]: { content: "saved", mtimeMs: 1 } };
	});

	const [[, byJump], [, byRow]] = openedBy;
	const inSlot = () => startUnopened({ hasEnded: true, workAreaWidth: NARROW });
	/** Each jumps while another shell of the session is held. */
	const jumps: [string, () => Promise<{ app: App; terminal: string }>][] = [
		[
			"a jump that opens the session",
			async () => {
				const started = await inSlot();
				await byJump(started);
				return started;
			},
		],
		[
			"a jump to a session that its row still opens",
			async () => {
				const started = await inSlot();
				await byRow(started);
				await started.board.press();
				return started;
			},
		],
		[
			"a jump to a floating shell",
			async () => {
				const app = start(savedAt(MAIN, LINKED), NARROW);
				await app.header(B);
				backend.holds = ["create terminal"];
				await app.row(B, LINKED);
				const terminal = await addFloatingShell(app);
				await app.jumpToTerminal(terminal);
				return { app, terminal };
			},
		],
	];

	describe.each(jumps)("%s", (_, jump) => {
		const typeAfterJump = async () => {
			const { app, terminal } = await jump();
			expect(backend.held.map(({ call }) => call)).toEqual(["create terminal"]);
			expectSupervisor(app, LINKED, terminal);
			await app.dispatch(B, { type: "session/openViewer", worktreeId: LINKED });
			await typeText(app, "typed");
			return { app, terminal };
		};
		const expectUnsaved = (app: App) => {
			expect(app.state(B)?.selectedWorktreeId).toBe(LINKED);
			expect(text()).toBe("typed");
			expect([...backend.unsaved]).toEqual([file]);
			expect(isAsked()).toBe(false);
		};

		it("is over before the other shell has started, and typed text stays", async () => {
			const { app, terminal } = await typeAfterJump();

			await app.release();

			expectUnsaved(app);
			expectSupervisor(app, LINKED, terminal);
		});

		it("asks about the text when it is pressed again, and a cancel keeps it", async () => {
			const { app, terminal } = await typeAfterJump();

			await changesNothing(app, async () => {
				await app.jumpToTerminal(terminal);
				expect(isAsked()).toBe(true);
				await press(app, "Cancel");
			});

			expectUnsaved(app);
			await app.release();
			expectUnsaved(app);
			expectSupervisor(app, LINKED, terminal);
		});

		it.each([
			["Discard", "saved"],
			["Save", "typed"],
		])("goes on after %s", async (answer, content) => {
			const { app, terminal } = await typeAfterJump();
			app.jumped.length = 0;
			await app.jumpToTerminal(terminal);

			await press(app, answer);

			expect(app.session(B, LINKED)?.viewerOpen).toBe(false);
			expect(backend.files[file].content).toBe(content);
			expectSupervisor(app, LINKED, terminal);
			await app.release();
			expectSupervisor(app, LINKED, terminal);
		});
	});

	it("stays when it is typed after a jump to the main session", async () => {
		backend.files = { [readme(MAIN)]: { content: "saved", mtimeMs: 1 } };
		const app = start(savedAt(MAIN, LINKED), NARROW);
		backend.holds = ["create terminal"];
		await app.jump(B);
		expect(backend.held).toHaveLength(1);
		expect(app.jumped).toEqual(["close the board"]);
		await app.dispatch(B, { type: "session/openViewer", worktreeId: MAIN });
		await typeText(app, "typed");

		await app.release();

		expect(text()).toBe("typed");
		expect(app.jumped).toEqual(["close the board"]);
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

	await expectRefusal(
		app,
		GONE,
		() => app.does(() => editor.answer("proceed")),
		{ questions: 1 },
	);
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

			await expectRefusal(app, "Its worktree is not there any more.", () =>
				app.jumpToTerminal(terminal),
			);
		},
	);

	it("the window does not know the workspace, as after a clean start", async () => {
		const app = start();

		await expectRefusal(app, "Its workspace is not open in this window.", () =>
			app.jump("fallback"),
		);
	});

	it.each<[string, (app: App) => Promise<void>]>([
		["to its main session", (app) => app.jump(B)],
		["to a terminal", (app) => app.jumpToTerminal(runsIn(LINKED))],
	])("the folder of the workspace is gone, %s", async (_, jump) => {
		const app = start();
		delete backend.folders[MAIN];

		await expectRefusal(app, `no repository at ${MAIN}`, () => jump(app));
	});

	it.each<[string, (app: App) => Promise<void>]>([
		["to its main session", (app) => app.jump(B)],
		["to a terminal", (app) => app.jumpToTerminal("t-before")],
	])("and says nothing when the operator cancels one %s", async (_, jump) => {
		const app = start(nameIn(savedAt(MAIN, LINKED), runsIn(LINKED)));

		await changesNothing(app, async () => {
			await jump(app);
			await app.does(() => editor.answer("cancel"));
		});

		expect(editor.asked).toBe(1);
		expect(app.failures).toEqual([]);
	});
});

describe("a file opened at a line, which is still read", () => {
	const reading = async () => {
		const app = start();
		await app.header(B);
		await app.row(B, LINKED);
		const [terminal] = app.panes(B, LINKED);
		backend.files[readme(LINKED)] = { content: "text", mtimeMs: 1 };
		backend.holds = ["open file"];
		await app.dispatch(B, {
			type: "session/selectFileAtLocation",
			worktreeId: LINKED,
			relativePath: "README.md",
			revealLine: 20,
			revealColumn: 3,
			transient: false,
		});
		const focused = document.body.appendChild(document.createElement("input"));
		onTestFinished(() => focused.remove());
		focused.focus();
		return { app, terminal: terminal!, focused };
	};

	it.each<[string, (app: App) => Promise<unknown>]>([
		["at once", async () => {}],
		["after one to the main session", (app) => app.jump(B)],
	])(
		"goes to its line without the focus after a jump, %s",
		async (_, before) => {
			const { app, terminal, focused } = await reading();
			await before(app);
			await app.jumpToTerminal(terminal);
			expect(app.jumped.at(-1)).toBe("close the board");
			focused.focus();

			while (backend.held.length > 0) await app.release();

			expect(text()).toBe("text");
			expect(monaco().dataset.line).toBe("20");
			expect(document.activeElement).toBe(focused);
		},
	);

	it("takes the focus without a jump", async () => {
		const { app } = await reading();

		await app.release();

		expect(monaco().dataset.line).toBe("20");
		expect(document.activeElement).toBe(monaco());
	});
});
