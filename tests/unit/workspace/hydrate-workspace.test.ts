import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useState } from "react";
import { useWorkspaceLifecycle } from "../../../src/app/hooks/use-workspace-lifecycle";
import { useWorkspaceRemoval } from "../../../src/app/hooks/use-workspace-removal";
import { useActiveWorkspace } from "../../../src/app/hooks/use-active-workspace";
import { useWorktreeSelection } from "../../../src/app/hooks/use-worktree-selection";
import { useAutoRunNavigation } from "../../../src/app/hooks/use-auto-run-navigation";
import type { AutoRunJump } from "../../../shared/contracts/auto-runs";
import {
	createAppWorkspacesState,
	appWorkspacesReducer,
	type AppWorkspacesAction,
	type AppWorkspacesState,
} from "../../../src/features/workspace/logic/app-workspaces-state";
import { createWorkspaceState } from "../../../src/features/workspace/logic/workspace-state";
import type { AppWorkspace } from "../../../shared/models/app-workspace";
import {
	PersistedWorktreeSessionSchema,
	type PersistedWorktreeSession,
	type WorkspaceSnapshot,
} from "../../../shared/models/persisted-workspace-state";
import {
	dormantWorkspace,
	loadedWorkspace,
	nextSaved,
	repo,
	savedWithTerminals,
	savedWorkspace,
	worktree,
} from "../helpers/saved-workspace";
import { lifecycleOptions } from "../helpers/workspace-lifecycle-options";

const openRepositoryMock = vi.hoisted(() => vi.fn());
const listWorktreesMock = vi.hoisted(() => vi.fn());
const rebaseWorktreeIdsMock = vi.hoisted(() => vi.fn());
const terminalsListMock = vi.hoisted(() => vi.fn());
const createSessionMock = vi.hoisted(() => vi.fn());

vi.mock("../../../src/lib/desktop-client", () => ({
	workspace: {
		openRepository: openRepositoryMock,
		readRestoreState: vi.fn(),
		writeRestoreState: vi.fn(),
		onOpenPicker: vi.fn(() => vi.fn()),
	},
	repository: {
		listWorktrees: listWorktreesMock,
	},
	terminals: {
		create: createSessionMock,
		sendInput: vi.fn(),
		list: terminalsListMock,
		onOutput: vi.fn(() => vi.fn()),
		onExit: vi.fn(() => vi.fn()),
		onState: vi.fn(() => vi.fn()),
		onError: vi.fn(() => vi.fn()),
	},
	reviewComments: {
		rebaseWorktreeIds: rebaseWorktreeIdsMock,
	},
	agentPtys: {
		remove: vi.fn(() => Promise.resolve()),
	},
	diagnostics: {
		logShellEvent: vi.fn(() => Promise.resolve()),
	},
}));

function makeHarness(initial: AppWorkspacesState) {
	const appDispatchLog: AppWorkspacesAction[] = [];
	const registry = { current: initial };
	const dispatchAppWorkspaces = (action: AppWorkspacesAction) => {
		appDispatchLog.push(action);
		registry.current = appWorkspacesReducer(registry.current, action);
	};

	const stateOf = (workspaceId: string) =>
		registry.current.workspacesById[workspaceId]?.workspaceState ?? null;
	const options = lifecycleOptions({
		appWorkspacesRef: registry,
		dispatchAppWorkspaces,
		getWorkspaceStateById: stateOf,
		createSession: createSessionMock,
	});

	return {
		options,
		registry,
		appDispatchLog,
		/** The worktrees whose saved sessions wait. */
		pending: (workspaceId: string) =>
			stateOf(workspaceId)?.pendingRestoreSessions.map(
				({ worktreeId }) => worktreeId,
			),
	};
}

describe("activateWorkspace on a dormant workspace", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		terminalsListMock.mockResolvedValue([]);
		createSessionMock.mockResolvedValue({
			id: "reopened",
			workspaceId: "workspace:repoB",
			worktreeId: "/repos/repoB",
			cwd: "/repos/repoB",
			status: "running",
			exitCode: null,
		});
	});

	it("leaves the reopened terminals in the active state and the rest pending", async () => {
		const saved = savedWithTerminals(
			"workspace:repoB",
			"/repos/repoB",
			["/repos/repoB", "/repos/repoB-feature"],
			"/repos/repoB-feature",
		);
		openRepositoryMock.mockResolvedValueOnce({
			workspaceId: "workspace:repoB",
			repository: repo("/repos/repoB"),
		});
		listWorktreesMock.mockResolvedValueOnce([
			worktree("/repos/repoB", true),
			worktree("/repos/repoB-feature", false),
		]);
		const { result } = renderHook(() => {
			const workspaces = useActiveWorkspace();
			const lifecycle = useWorkspaceLifecycle(
				lifecycleOptions({ ...workspaces, createSession: createSessionMock }),
			);
			return { workspaces, lifecycle };
		});
		act(() =>
			result.current.workspaces.dispatchAppWorkspaces({
				type: "workspace/register",
				workspace: dormantWorkspace(saved),
			}),
		);

		await act(async () => {
			await result.current.lifecycle.activateWorkspace("workspace:repoB");
		});

		const { workspaces } = result.current;
		expect(
			workspaces.workspaceState.sessionsByWorktreeId["/repos/repoB-feature"]
				.processSessionIds,
		).toHaveLength(1);
		expect(
			workspaces.workspaceState.processSessionsById["p:/repos/repoB-feature"]
				.terminalSessionId,
		).toBe("reopened");
		expect(workspaces.workspaceState.pendingRestoreSessions).toEqual([
			saved.snapshot.worktreeSessions[0],
		]);
	});
});

describe("while a dormant workspace reopens its terminals", () => {
	const A = "workspace:repoA";
	const B = "workspace:repoB";
	const MAIN_A = "/repos/repoA";
	const OTHER_A = "/repos/repoA-x";
	const MAIN_B = "/repos/repoB";
	const FEATURE_B = "/repos/repoB-feature";

	let pushJump: (target: AutoRunJump) => void;
	let finishReopening: () => void;
	let created: number;

	beforeEach(() => {
		// Not cleared only: an answer a test did not use must not reach the next.
		vi.resetAllMocks();
		finishReopening = () => {};
		created = 0;
		const session = (worktreeId: string) => ({
			id: `t${++created}`,
			workspaceId: B,
			worktreeId,
			cwd: worktreeId,
			status: "running",
			exitCode: null,
		});
		createSessionMock.mockImplementation(
			async (_workspaceId: string, worktreeId: string) => session(worktreeId),
		);
		// The snapshot's selected session is reopened first, and is held here.
		createSessionMock.mockImplementationOnce(
			(_workspaceId: string, worktreeId: string) =>
				new Promise((resolve) => {
					const held = session(worktreeId);
					finishReopening = () => resolve(held);
				}),
		);
		terminalsListMock.mockResolvedValue([]);
		openRepositoryMock.mockResolvedValue({
			workspaceId: B,
			repository: repo(MAIN_B),
		});
		listWorktreesMock.mockResolvedValue([
			worktree(MAIN_B, true),
			worktree(FEATURE_B, false),
		]);
		(window as unknown as { phingoo: unknown }).phingoo = {
			autoRuns: {
				onJump: (cb: (target: AutoRunJump) => void) => {
					pushJump = cb;
					return () => {};
				},
			},
		};
	});

	afterEach(() => {
		delete (window as unknown as { phingoo?: unknown }).phingoo;
	});

	type App = ReturnType<typeof setup>;

	function setup(selectedInB: string | null = FEATURE_B) {
		const saved = savedWithTerminals(
			B,
			MAIN_B,
			[MAIN_B, FEATURE_B],
			selectedInB,
		);
		const closeInsights = vi.fn();
		const requestTerminalFocus = vi.fn();
		const setWorkspacePickerOpen = vi.fn();
		const hook = renderHook(() => {
			const workspaces = useActiveWorkspace();
			const [savedSnapshot, setSavedSnapshot] =
				useState<WorkspaceSnapshot | null>(null);
			const removal = useWorkspaceRemoval({
				appWorkspacesRef: workspaces.appWorkspacesRef,
				dispatchAppWorkspaces: workspaces.dispatchAppWorkspaces,
				stopSession: vi.fn(async () => {}),
				removeSession: vi.fn(),
			});
			const lifecycle = useWorkspaceLifecycle(
				lifecycleOptions({
					...workspaces,
					savedSnapshot,
					setSavedSnapshot,
					setWorkspacePickerOpen,
					createSession: createSessionMock,
				}),
			);
			const selection = useWorktreeSelection({
				...workspaces,
				...lifecycle,
				listRunning: vi.fn(),
			});
			const navigation = useAutoRunNavigation({
				rows: [],
				whisperStates: new Map(),
				getWorkspaceStateById: workspaces.getWorkspaceStateById,
				selectWorktree: selection.handleSelectSidebarWorktree,
				selectMainWorktree: selection.handleSelectMainWorktree,
				selectTerminal: selection.handleSelectTerminal,
				dispatchTo: workspaces.createScopedWorkspaceDispatch,
				workAreaWidth: 1200,
				requestTerminalFocus,
				openRunInOverlay: vi.fn(),
				closeInsights,
				showError: vi.fn(),
			});
			return { workspaces, lifecycle, removal, selection, navigation };
		});
		const now = () => hook.result.current;
		const register = (workspace: AppWorkspace) =>
			now().workspaces.dispatchAppWorkspaces({
				type: "workspace/register",
				workspace,
			});
		act(() => {
			const trees = [worktree(MAIN_A, true), worktree(OTHER_A, false)];
			register(loadedWorkspace(A, trees));
			register(dormantWorkspace(saved));
		});
		const entry = (workspaceId: string) =>
			now().workspaces.appWorkspaces.workspacesById[workspaceId];
		const stored = (workspaceId: string) => entry(workspaceId).workspaceState!;
		const setNote = (worktreeId: string, note: string) =>
			now().workspaces.dispatch({ type: "session/setNote", worktreeId, note });
		return {
			closeInsights,
			requestTerminalFocus,
			setWorkspacePickerOpen,
			setNote,
			entry,
			stored,
			listed: () => now().workspaces.appWorkspaces.workspaceOrder,
			active: () => now().workspaces.appWorkspaces.activeWorkspaceId,
			addDormant: (id: string, rootPath: string, worktreeIds: string[]) =>
				act(() =>
					register(
						dormantWorkspace(
							savedWithTerminals(id, rootPath, worktreeIds, worktreeIds[0]),
						),
					),
				),
			load: (workspaceId: string) =>
				now().lifecycle.activateWorkspace(workspaceId),
			hydrate: (workspaceId: string) =>
				now().lifecycle.hydrateWorkspace(workspaceId),
			activate: () =>
				act(async () => {
					void now().lifecycle.activateWorkspace(B);
				}),
			restore: () =>
				act(async () => {
					void now().lifecycle.restoreWorkspace(saved.snapshot, "prompt");
				}),
			remove: async (workspaceId = B) => {
				const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
				await act(() => now().removal.handleRemoveWorkspace(workspaceId));
				confirm.mockRestore();
			},
			add: () => act(() => now().lifecycle.handleLoadPath(MAIN_B)),
			/** Adds the path without a wait for a load that is running. */
			beginAdd: async () => {
				let done!: Promise<void>;
				await act(async () => {
					done = now().lifecycle.handleLoadPath(MAIN_B);
				});
				return { done };
			},
			jump: (...workspaceIds: string[]) =>
				act(async () => {
					for (const workspaceId of workspaceIds) {
						pushJump({ kind: "workspace", workspaceId });
					}
				}),
			selectRow: (workspaceId: string, worktreeId: string) =>
				act(() => now().navigation.selectRow(workspaceId, worktreeId)),
			/** As the shortcuts do it: in the workspace on screen. */
			selectOnScreen: (worktreeId: string) =>
				now().selection.handleSelectWorktree(worktreeId),
			type: (worktreeId: string, note: string) =>
				act(() => setNote(worktreeId, note)),
			finish: () => act(async () => finishReopening()),
			/** What the next save writes for a worktree of B. */
			savedNote: (worktreeId: string) => nextSaved(entry(B), worktreeId)?.note,
			/** Note and terminals, in the stored state and in the active ref. */
			expectSession(worktreeId: string, note: string, terminal: string) {
				const states = [stored(B)];
				if (this.active() === B) {
					states.push(now().workspaces.activeWorkspaceStateRef.current);
				}
				for (const state of states) {
					const session = state.sessionsByWorktreeId[worktreeId];
					expect(session.note).toBe(note);
					expect(
						session.processSessionIds.map(
							(id) => state.processSessionsById[id].terminalSessionId,
						),
					).toEqual([terminal]);
				}
			},
		};
	}

	it("another row's selection keeps its note and terminals", async () => {
		const app = setup();
		await app.activate();

		await app.selectRow(B, MAIN_B);
		await app.finish();

		expect(app.stored(B).selectedWorktreeId).toBe(MAIN_B);
		app.expectSession(MAIN_B, `saved ${MAIN_B}`, "t2");
		app.expectSession(FEATURE_B, `saved ${FEATURE_B}`, "t1");
	});

	it("a row of the selected workspace loads it if it is not loaded", async () => {
		const app = setup(null);
		await app.remove(A);
		expect(app.active()).toBe(B);

		await act(async () => {
			void app.selectRow(B, MAIN_B);
		});
		await app.finish();

		app.expectSession(MAIN_B, `saved ${MAIN_B}`, "t1");
	});

	it("a shortcut in the workspace on screen wins over the way to another that is not rendered", async () => {
		const app = setup();
		await app.activate();
		await app.finish();
		await app.selectRow(A, MAIN_A);

		await act(async () => {
			await app.load(B);
			await app.selectOnScreen(OTHER_A);
		});

		expect(app.active()).toBe(A);
		expect(app.stored(A).selectedWorktreeId).toBe(OTHER_A);
		expect(app.stored(B).selectedWorktreeId).toBe(FEATURE_B);
	});

	it("a note typed into the selected session stays", async () => {
		const app = setup();
		await app.activate();

		app.type(FEATURE_B, "typed");
		await app.finish();

		app.expectSession(FEATURE_B, "typed", "t1");
	});

	it.each([
		["come back afterwards", false],
		["come back before they are done", true],
	])(
		"a note typed before leaving the workspace stays (%s)",
		async (_name, early) => {
			const app = setup();
			await app.activate();
			app.type(FEATURE_B, "typed");
			await app.selectRow(A, OTHER_A);

			if (!early) await app.finish();
			await act(async () => {
				void app.selectRow(B, FEATURE_B);
			});
			await app.finish();

			app.expectSession(FEATURE_B, "typed", "t1");
		},
	);

	it.each([
		["a click on a row of A", "row"],
		["a second jump, to A", "jump"],
	])(
		"a jump ends quietly once its workspace is left by %s",
		async (_name, how) => {
			const app = setup();
			await app.jump(B);

			if (how === "row") await app.selectRow(A, OTHER_A);
			else await app.jump(A);
			const selectedInA = how === "row" ? OTHER_A : MAIN_A;
			app.closeInsights.mockClear();
			await app.finish();

			expect(app.active()).toBe(A);
			expect(app.stored(A).selectedWorktreeId).toBe(selectedInA);
			expect(app.closeInsights).not.toHaveBeenCalled();
			expect(app.requestTerminalFocus).not.toHaveBeenCalled();

			await app.selectRow(B, MAIN_B);
			app.expectSession(MAIN_B, `saved ${MAIN_B}`, "t1");
		},
	);

	it("a jump does not reopen a session the operator has opened meanwhile", async () => {
		const app = setup();
		await app.jump(B);

		await act(async () => void app.selectRow(B, MAIN_B));
		app.type(MAIN_B, "typed");
		await app.finish();

		app.expectSession(MAIN_B, "typed", "t1");
		expect(createSessionMock).toHaveBeenCalledTimes(1);
		expect(app.closeInsights).toHaveBeenCalledTimes(1);
	});

	it.each<[string, string, (app: App) => Promise<void>]>([
		[
			"restored at the start, then removed and added again",
			"t4",
			async (app) => {
				await app.restore();
				await app.finish();
				await app.selectRow(B, MAIN_B);
				await app.remove();
				await app.add();
			},
		],
		[
			"opened by a jump, then removed and added again",
			"t3",
			async (app) => {
				await app.jump(B);
				await app.finish();
				await app.remove();
				await app.add();
			},
		],
	])(
		"a session opens again once its workspace was %s",
		async (_name, terminal, openAndReturn) => {
			const app = setup();
			await openAndReturn(app);

			await app.selectRow(B, MAIN_B);
			app.expectSession(MAIN_B, `saved ${MAIN_B}`, terminal);

			app.type(MAIN_B, "typed later");
			expect(app.savedNote(MAIN_B)).toBe("typed later");
		},
	);

	it("a loaded workspace that is left and added by its path is selected as it is", async () => {
		const app = setup();
		await app.activate();
		await app.finish();
		await app.selectRow(B, MAIN_B);
		app.type(MAIN_B, "typed");
		await app.selectRow(A, OTHER_A);

		await app.add();

		expect(app.active()).toBe(B);
		expect(app.stored(B).selectedWorktreeId).toBe(MAIN_B);
		app.expectSession(MAIN_B, "typed", "t2");
		app.expectSession(FEATURE_B, `saved ${FEATURE_B}`, "t1");
		expect(createSessionMock).toHaveBeenCalledTimes(2);
	});

	it.each([
		["the first", 0],
		["the second", 1],
	])(
		"a jump whose repository is slow to open does not undo what was typed (%s of two)",
		async (_name, slow) => {
			const opened = { workspaceId: B, repository: repo(MAIN_B) };
			let openLate = () => {};
			const late = () =>
				new Promise((resolve) => {
					openLate = () => resolve(opened);
				});
			if (slow === 1) openRepositoryMock.mockResolvedValueOnce(opened);
			openRepositoryMock.mockImplementationOnce(late);
			const app = setup();
			await app.jump(B, B);
			if (slow === 0) await act(async () => openLate());
			await app.finish();
			app.type(MAIN_B, "typed");

			await act(async () => openLate());

			app.expectSession(MAIN_B, "typed", "t1");
			expect(app.savedNote(FEATURE_B)).toBe(`saved ${FEATURE_B}`);
			expect(createSessionMock).toHaveBeenCalledTimes(1);
		},
	);

	it("two jumps that load the workspace at once open the main session once", async () => {
		const app = setup();
		await app.jump(B, B);
		app.type(MAIN_B, "typed");
		await app.finish();

		app.expectSession(MAIN_B, "typed", "t1");
		expect(app.stored(B).selectedWorktreeId).toBe(MAIN_B);
		expect(createSessionMock).toHaveBeenCalledTimes(1);
	});

	it("a jump to the selected workspace keeps what is typed but not rendered yet", async () => {
		const app = setup();
		await app.jump(B);
		await app.finish();
		await act(async () => {
			app.setNote(MAIN_B, "typed");
			await app.load(B);
			app.setNote(FEATURE_B, "typed too");
		});
		app.expectSession(MAIN_B, "typed", "t1");
		await app.selectRow(B, FEATURE_B);
		app.expectSession(FEATURE_B, "typed too", "t2");
	});

	/** Holds the next opening of a repository until it is told how to end. */
	function holdOpening() {
		let succeed!: (workspaceId: string, rootPath: string) => void;
		let fail!: (reason: string) => void;
		openRepositoryMock.mockImplementationOnce(
			() =>
				new Promise((resolve, reject) => {
					succeed = (workspaceId, rootPath) =>
						resolve({ workspaceId, repository: repo(rootPath) });
					fail = (reason) => reject(new Error(reason));
				}),
		);
		return {
			succeed: (workspaceId: string, rootPath: string) =>
				act(async () => succeed(workspaceId, rootPath)),
			fail: (reason: string) => act(async () => fail(reason)),
		};
	}

	it("a workspace that is loading and is added by its path meanwhile gets its saved sessions once", async () => {
		const opening = holdOpening();
		const app = setup();
		await app.jump(B);
		const { done } = await app.beginAdd();

		await opening.succeed(B, MAIN_B);
		app.type(FEATURE_B, "typed");
		await app.finish();
		await done;

		app.expectSession(FEATURE_B, "typed", "t1");
		expect(createSessionMock).toHaveBeenCalledTimes(1);
		expect(app.active()).toBe(B);
		expect(app.listed()).toEqual([A, B]);
		expect(app.setWorkspacePickerOpen.mock.calls).toEqual([[false]]);
		await app.selectRow(B, MAIN_B);
		app.expectSession(MAIN_B, `saved ${MAIN_B}`, "t2");
	});

	/** Neither waits for the load. */
	const byRow = (app: App) =>
		act(async () => {
			void app.selectRow(B, MAIN_B);
		});
	const byJump = (app: App) => app.jump(B);
	it.each([
		["row", "opens the repository", byRow, true, FEATURE_B, MAIN_B],
		["row", "reopens the terminals", byRow, false, MAIN_B, FEATURE_B],
		["jump", "opens the repository", byJump, true, MAIN_B, FEATURE_B],
		["jump", "reopens the terminals", byJump, false, MAIN_B, FEATURE_B],
	])(
		"a workspace whose load begins by a %s while its path is being added gets its saved sessions once (the load %s)",
		async (_by, _name, load, stillOpening, shown, other) => {
			const trees = [worktree(MAIN_B, true), worktree(FEATURE_B, false)];
			let list!: () => void;
			listWorktreesMock.mockImplementationOnce(
				() => new Promise((resolve) => (list = () => resolve(trees))),
			);
			const app = setup();
			const { done } = await app.beginAdd();
			const opening = stillOpening ? holdOpening() : undefined;
			await load(app);

			await act(async () => list());
			await opening?.succeed(B, MAIN_B);
			app.type(shown, "typed");
			await app.finish();
			await done;

			app.expectSession(shown, "typed", "t1");
			expect(createSessionMock).toHaveBeenCalledTimes(1);
			expect(app.active()).toBe(B);
			expect(app.setWorkspacePickerOpen.mock.calls).toEqual([[false]]);
			await app.selectRow(B, other);
			app.expectSession(other, `saved ${other}`, "t2");
		},
	);

	it("a workspace that is left while it loads is selected again when its path is added", async () => {
		const app = setup();
		await app.activate();
		app.type(FEATURE_B, "typed");
		await app.selectRow(A, OTHER_A);
		const { done } = await app.beginAdd();

		// In one act, so that the add goes on before the load's last step renders.
		await act(async () => {
			finishReopening();
			await done;
		});

		expect(app.active()).toBe(B);
		app.expectSession(FEATURE_B, "typed", "t1");
		await app.selectRow(B, MAIN_B);
		app.expectSession(MAIN_B, `saved ${MAIN_B}`, "t2");
		expect(createSessionMock).toHaveBeenCalledTimes(2);
		expect(app.stored(A).selectedWorktreeId).toBe(OTHER_A);
		expect(app.setWorkspacePickerOpen.mock.calls).toEqual([[false]]);
	});

	it("a path is added although a load of its workspace fails meanwhile", async () => {
		const opening = holdOpening();
		const app = setup();
		let reported: unknown;
		await act(async () => {
			void app.load(B).catch((error) => (reported = error));
		});
		const { done } = await app.beginAdd();

		await opening.fail("busy");
		await app.finish();
		await done;

		expect(reported).toEqual(new Error("busy"));
		expect(app.active()).toBe(B);
		app.expectSession(FEATURE_B, `saved ${FEATURE_B}`, "t1");
		expect(app.setWorkspacePickerOpen.mock.calls).toEqual([[false]]);
	});

	it.each<[string, (app: App) => Promise<unknown>]>([
		["the operator", (app) => app.load(B)],
		["the background", (app) => app.hydrate(B)],
	])(
		"an entry whose repository is loaded under another id stays, with both sets of notes (%s)",
		async (_name, load) => {
			const app = setup();
			app.type(MAIN_A, "typed");
			openRepositoryMock.mockResolvedValue({
				workspaceId: A,
				repository: repo(MAIN_A),
			});
			listWorktreesMock.mockResolvedValue([worktree(MAIN_A, true)]);

			await act(async () => {
				await load(app);
			});

			expect(app.listed()).toEqual([A, B]);
			expect(app.active()).toBe(A);
			expect(app.stored(A).sessionsByWorktreeId[MAIN_A].note).toBe("typed");
			// A workspace that is not loaded is saved again as it was.
			expect(app.stored(B)).toBeNull();
			expect(
				app
					.entry(B)
					.persistedSnapshot?.snapshot.worktreeSessions.map(({ note }) => note),
			).toEqual([`saved ${MAIN_B}`, `saved ${FEATURE_B}`]);
			expect(createSessionMock).not.toHaveBeenCalled();
		},
	);

	it("a background load that fails does not bring back an entry that went away meanwhile", async () => {
		const opening = holdOpening();
		const app = setup();
		let done!: Promise<boolean>;
		await act(async () => {
			done = app.hydrate(B);
		});
		await app.remove();

		await opening.fail("busy");

		await expect(done).resolves.toBe(false);
		expect(app.listed()).toEqual([A]);
	});

	it("a background load goes on when the operator's load fails before it", async () => {
		const opening = holdOpening();
		const app = setup();
		let done!: Promise<boolean>;
		let reported: unknown;
		await act(async () => {
			void app.load(B).catch((error) => (reported = error));
			done = app.hydrate(B);
		});

		await opening.fail("busy");

		await expect(done).resolves.toBe(true);
		expect(reported).toEqual(new Error("busy"));
		expect(app.entry(B).loadError).toBeNull();
		expect(app.active()).toBe(A);
		expect(app.savedNote(FEATURE_B)).toBe(`saved ${FEATURE_B}`);
		await app.jump(B);
		await app.finish();
		app.expectSession(MAIN_B, `saved ${MAIN_B}`, "t1");
		expect(createSessionMock).toHaveBeenCalledTimes(1);
	});

	it("a load that fails is reported to everyone who waits for it, and can be tried again", async () => {
		let fail!: () => void;
		openRepositoryMock.mockImplementationOnce(
			() =>
				new Promise((_resolve, reject) => {
					fail = () => reject(new Error("gone"));
				}),
		);
		const app = setup();
		const reported: unknown[] = [];
		await act(async () => {
			for (let i = 0; i < 2; i++) {
				void app.load(B).catch((error) => reported.push(error));
			}
			fail();
		});
		expect(reported).toEqual([new Error("gone"), new Error("gone")]);
		expect(app.active()).toBe(A);

		await app.jump(B);
		await app.finish();
		app.expectSession(MAIN_B, `saved ${MAIN_B}`, "t1");
	});

	it("two workspaces that load at once each keep their own sessions", async () => {
		const C = "workspace:repoC";
		const MAIN_C = "/repos/repoC";
		const app = setup();
		app.addDormant(C, MAIN_C, [MAIN_C]);
		let openB!: () => void;
		openRepositoryMock.mockImplementation((path: string) =>
			path === MAIN_C
				? Promise.resolve({ workspaceId: C, repository: repo(MAIN_C) })
				: new Promise((resolve) => {
						openB = () => resolve({ workspaceId: B, repository: repo(MAIN_B) });
					}),
		);
		listWorktreesMock.mockImplementation(async (workspaceId: string) =>
			workspaceId === C
				? [worktree(MAIN_C, true)]
				: [worktree(MAIN_B, true), worktree(FEATURE_B, false)],
		);

		await app.jump(B, C);
		await app.finish();
		expect(app.active()).toBe(C);
		expect(app.stored(B)).toBeNull();
		await act(async () => openB());

		const opened = (workspaceId: string) =>
			Object.values(app.stored(workspaceId).processSessionsById)
				.filter((process) => process.terminalSessionId !== null)
				.map((process) => process.id)
				.sort();
		expect(app.active()).toBe(C);
		expect(opened(C)).toEqual([`p:${MAIN_C}`]);
		expect(opened(B)).toEqual([]);
		await app.jump(B);
		await app.selectRow(B, FEATURE_B);
		expect(opened(B)).toEqual([`p:${MAIN_B}`, `p:${FEATURE_B}`]);
		expect(createSessionMock).toHaveBeenCalledTimes(3);
	});

	it.each([
		["the background begins first", true],
		["the operator begins first", false],
	])(
		"a load by the operator and one in the background open the workspace once (%s)",
		async (_name, backgroundFirst) => {
			const app = setup();
			const background = () => app.hydrate(B);
			let done!: Promise<unknown>;
			await act(async () => {
				if (backgroundFirst) done = background();
				void app.load(B);
				if (!backgroundFirst) done = background();
			});
			app.type(FEATURE_B, "typed");
			await app.finish();

			await expect(done).resolves.toBe(true);
			expect(app.active()).toBe(B);
			app.expectSession(FEATURE_B, "typed", "t1");
			await app.selectRow(B, MAIN_B);
			app.expectSession(MAIN_B, `saved ${MAIN_B}`, "t2");
		},
	);

	it("a jump opens the main session before the loaded workspace has rendered", async () => {
		const app = setup();
		await act(async () => {
			pushJump({ kind: "workspace", workspaceId: B });
			// Nothing renders until this callback is done.
			await new Promise((resolve) => setTimeout(resolve));
			expect(app.active()).toBe(A);
		});
		await app.finish();

		app.expectSession(MAIN_B, `saved ${MAIN_B}`, "t1");
	});
});

describe("hydrateWorkspace", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	function baseRegistry(): AppWorkspacesState {
		// Active, live workspace A.
		const stateA = createWorkspaceState([worktree("/repos/repoA", true)]);
		let state = createAppWorkspacesState();
		state = appWorkspacesReducer(state, {
			type: "workspace/register",
			workspace: {
				workspaceId: "workspace:repoA",
				repository: repo("/repos/repoA"),
				worktrees: [worktree("/repos/repoA", true)],
				workspaceState: stateA,
				persistedSnapshot: null,
				hydrationState: "active",
				loadError: null,
			},
		});
		// Dormant workspace B with a two-session persisted snapshot.
		state = appWorkspacesReducer(state, {
			type: "workspace/register",
			workspace: {
				workspaceId: "workspace:repoB",
				repository: repo("/repos/repoB"),
				worktrees: [],
				workspaceState: null,
				persistedSnapshot: savedWorkspace(
					"workspace:repoB",
					"/repos/repoB",
					["/repos/repoB", "/repos/repoB-feature"],
					"/repos/repoB",
				),
				hydrationState: "dormant",
				loadError: null,
			},
		});
		return state;
	}

	it("hydrates a dormant workspace without selecting it", async () => {
		openRepositoryMock.mockResolvedValueOnce({
			workspaceId: "workspace:repoB",
			repository: repo("/repos/repoB"),
		});
		listWorktreesMock.mockResolvedValueOnce([
			worktree("/repos/repoB", true),
			worktree("/repos/repoB-feature", false),
		]);

		const harness = makeHarness(baseRegistry());
		const { result } = renderHook(() => useWorkspaceLifecycle(harness.options));

		const ok = await result.current.hydrateWorkspace("workspace:repoB");

		expect(ok).toBe(true);
		const registered = harness.appDispatchLog.filter(
			(a) => a.type === "workspace/register",
		);
		expect(
			registered.at(-1)?.type === "workspace/register" &&
				registered.at(-1)?.workspace.hydrationState,
		).toBe("inactiveLive");
		expect(
			harness.appDispatchLog.some((a) => a.type === "workspace/select"),
		).toBe(false);
		// Every saved session became pending (terminals lazy) — selected included.
		expect(harness.pending("workspace:repoB")).toEqual([
			"/repos/repoB",
			"/repos/repoB-feature",
		]);
		expect(createSessionMock).not.toHaveBeenCalled();
	});

	it("returns true without dispatching when the workspace is already live", async () => {
		const harness = makeHarness(baseRegistry());
		// Re-register B as live.
		harness.registry.current = appWorkspacesReducer(harness.registry.current, {
			type: "workspace/register",
			workspace: {
				workspaceId: "workspace:repoB",
				repository: repo("/repos/repoB"),
				worktrees: [worktree("/repos/repoB", true)],
				workspaceState: createWorkspaceState([worktree("/repos/repoB", true)]),
				persistedSnapshot: null,
				hydrationState: "inactiveLive",
				loadError: null,
			},
		});
		harness.appDispatchLog.length = 0;

		const { result } = renderHook(() => useWorkspaceLifecycle(harness.options));
		const ok = await result.current.hydrateWorkspace("workspace:repoB");

		expect(ok).toBe(true);
		expect(openRepositoryMock).not.toHaveBeenCalled();
		expect(harness.appDispatchLog).toEqual([]);
	});

	it("removes the stale registry entry when the reopened id drifts", async () => {
		openRepositoryMock.mockResolvedValueOnce({
			workspaceId: "workspace:repoB-canonical",
			repository: repo("/repos/repoB"),
		});
		listWorktreesMock.mockResolvedValueOnce([worktree("/repos/repoB", true)]);

		const harness = makeHarness(baseRegistry());
		const { result } = renderHook(() => useWorkspaceLifecycle(harness.options));

		const ok = await result.current.hydrateWorkspace("workspace:repoB");

		expect(ok).toBe(true);
		expect(
			harness.appDispatchLog.some(
				(a) =>
					a.type === "workspace/remove" && a.workspaceId === "workspace:repoB",
			),
		).toBe(true);
	});

	it("marks loadError and returns false when openRepository throws", async () => {
		openRepositoryMock.mockRejectedValueOnce(new Error("ENOENT"));

		let state = createAppWorkspacesState();
		state = appWorkspacesReducer(state, {
			type: "workspace/register",
			workspace: {
				workspaceId: "workspace:gone",
				repository: repo("/repos/gone"),
				worktrees: [],
				workspaceState: null,
				persistedSnapshot: savedWorkspace(
					"workspace:gone",
					"/repos/gone",
					["/repos/gone"],
					"/repos/gone",
				),
				hydrationState: "dormant",
				loadError: null,
			},
		});

		const harness = makeHarness(state);
		const { result } = renderHook(() => useWorkspaceLifecycle(harness.options));

		const ok = await result.current.hydrateWorkspace("workspace:gone");

		expect(ok).toBe(false);
		const reg = harness.appDispatchLog
			.filter((a) => a.type === "workspace/register")
			.at(-1);
		expect(
			reg?.type === "workspace/register" && reg.workspace.hydrationState,
		).toBe("dormant");
		expect(
			reg?.type === "workspace/register" && reg.workspace.loadError,
		).toContain("ENOENT");
	});

	it("returns false when the workspace id is unknown", async () => {
		const harness = makeHarness(baseRegistry());
		const { result } = renderHook(() => useWorkspaceLifecycle(harness.options));
		const ok = await result.current.hydrateWorkspace("workspace:nope");
		expect(ok).toBe(false);
		expect(openRepositoryMock).not.toHaveBeenCalled();
	});

	it("bails out without registering when the workspace goes live mid-hydration", async () => {
		openRepositoryMock.mockResolvedValueOnce({
			workspaceId: "workspace:repoB",
			repository: repo("/repos/repoB"),
		});

		const harness = makeHarness(baseRegistry());

		// Simulate activateWorkspace winning the race: it finishes (registering
		// workspace:repoB as live) while hydrateWorkspace's own listWorktrees
		// await is still in flight.
		listWorktreesMock.mockImplementationOnce(async () => {
			harness.registry.current = appWorkspacesReducer(
				harness.registry.current,
				{
					type: "workspace/register",
					workspace: {
						workspaceId: "workspace:repoB",
						repository: repo("/repos/repoB"),
						worktrees: [worktree("/repos/repoB", true)],
						workspaceState: createWorkspaceState([
							worktree("/repos/repoB", true),
						]),
						persistedSnapshot: null,
						hydrationState: "active",
						loadError: null,
					},
				},
			);
			return [
				worktree("/repos/repoB", true),
				worktree("/repos/repoB-feature", false),
			];
		});

		const { result } = renderHook(() => useWorkspaceLifecycle(harness.options));
		harness.appDispatchLog.length = 0;

		const ok = await result.current.hydrateWorkspace("workspace:repoB");

		expect(ok).toBe(true);
		// No workspace/register dispatch after the liveness check should have
		// downgraded the now-active workspace back to inactiveLive.
		expect(
			harness.appDispatchLog.some(
				(a) =>
					a.type === "workspace/register" &&
					a.workspace.hydrationState === "inactiveLive",
			),
		).toBe(false);
		expect(
			harness.appDispatchLog.some((a) => a.type === "workspace/remove"),
		).toBe(false);
		// No saved session may wait again either — activateWorkspace owns this
		// workspace's state now.
		expect(harness.pending("workspace:repoB")).toEqual([]);
	});

	it("R1: does not downgrade a live workspace when hydration fails after the registry goes live mid-flight", async () => {
		openRepositoryMock.mockResolvedValueOnce({
			workspaceId: "workspace:repoB",
			repository: repo("/repos/repoB"),
		});

		const harness = makeHarness(baseRegistry());

		// Simulate activateWorkspace winning the race (as above), but this time
		// hydrateWorkspace's own listWorktrees call goes on to REJECT — a
		// transient failure racing a successful activateWorkspace must not be
		// allowed to downgrade the now-live workspace back to dormant+loadError.
		listWorktreesMock.mockImplementationOnce(async () => {
			harness.registry.current = appWorkspacesReducer(
				harness.registry.current,
				{
					type: "workspace/register",
					workspace: {
						workspaceId: "workspace:repoB",
						repository: repo("/repos/repoB"),
						worktrees: [worktree("/repos/repoB", true)],
						workspaceState: createWorkspaceState([
							worktree("/repos/repoB", true),
						]),
						persistedSnapshot: null,
						hydrationState: "active",
						loadError: null,
					},
				},
			);
			throw new Error("ENOENT");
		});

		const { result } = renderHook(() => useWorkspaceLifecycle(harness.options));
		harness.appDispatchLog.length = 0;

		const ok = await result.current.hydrateWorkspace("workspace:repoB");

		// The end state is hydrated (by activateWorkspace), even though this
		// call's own attempt failed — matches the success-path race semantics.
		expect(ok).toBe(true);
		// No dormant+loadError re-register should have clobbered the live workspace.
		expect(
			harness.appDispatchLog.some(
				(a) =>
					a.type === "workspace/register" &&
					a.workspace.hydrationState === "dormant",
			),
		).toBe(false);
		expect(harness.appDispatchLog).toEqual([]);
	});
});

describe("activateWorkspace — pending sessions of other workspaces (R2)", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	function pendingSession(worktreeId: string): PersistedWorktreeSession {
		return PersistedWorktreeSessionSchema.parse({
			worktreeId,
			note: "",
			reviewMode: "files",
			viewerMode: "file",
			selectedFilePath: null,
			selectedChangedFilePath: null,
			activeProcessSessionId: null,
			nextAdHocNumber: 1,
			processSessions: [],
		});
	}

	it("replacing one workspace's pending entries preserves another workspace's entries", async () => {
		openRepositoryMock.mockResolvedValueOnce({
			workspaceId: "workspace:repoA",
			repository: repo("/repos/repoA"),
		});
		listWorktreesMock.mockResolvedValueOnce([
			worktree("/repos/repoA", true),
			worktree("/repos/repoA-feature", false),
		]);

		// An earlier load of A left a session that is no longer saved.
		let state = createAppWorkspacesState();
		state = appWorkspacesReducer(state, {
			type: "workspace/register",
			workspace: {
				...loadedWorkspace("workspace:repoA", [worktree("/repos/repoA", true)]),
				workspaceState: createWorkspaceState(
					[worktree("/repos/repoA", true)],
					[pendingSession("/repos/repoA-stale")],
				),
			},
		});
		// Workspace A: dormant, with a two-session persisted snapshot — activating
		// it re-hydrates and re-populates ITS pending entries.
		state = appWorkspacesReducer(state, {
			type: "workspace/register",
			workspace: {
				workspaceId: "workspace:repoA",
				repository: repo("/repos/repoA"),
				worktrees: [],
				workspaceState: null,
				persistedSnapshot: savedWorkspace(
					"workspace:repoA",
					"/repos/repoA",
					["/repos/repoA", "/repos/repoA-feature"],
					"/repos/repoA",
				),
				hydrationState: "dormant",
				loadError: null,
			},
		});
		// Workspace C: already hydrated live by the background queue, with its own
		// pending (unvisited) entry.
		state = appWorkspacesReducer(state, {
			type: "workspace/register",
			workspace: {
				workspaceId: "workspace:repoC",
				repository: repo("/repos/repoC"),
				worktrees: [worktree("/repos/repoC", true)],
				workspaceState: {
					...createWorkspaceState([worktree("/repos/repoC", true)]),
					pendingRestoreSessions: [pendingSession("/repos/repoC")],
				},
				persistedSnapshot: null,
				hydrationState: "inactiveLive",
				loadError: null,
			},
		});

		const harness = makeHarness(state);
		const { result } = renderHook(() => useWorkspaceLifecycle(harness.options));
		await result.current.activateWorkspace("workspace:repoA");

		// C's entry must survive untouched — activating A must not wipe it.
		expect(harness.pending("workspace:repoC")).toEqual(["/repos/repoC"]);
		// A's stale entry is gone, replaced by what the fresh load has restored.
		expect(harness.pending("workspace:repoA")).toEqual([
			"/repos/repoA",
			"/repos/repoA-feature",
		]);
	});
});
