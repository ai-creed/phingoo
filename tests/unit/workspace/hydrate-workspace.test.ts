import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useState } from "react";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import { useWorkspaceLifecycle } from "../../../src/app/hooks/use-workspace-lifecycle";
import { useWorkspaceRemoval } from "../../../src/app/hooks/use-workspace-removal";
import { useActiveWorkspace } from "../../../src/app/hooks/use-active-workspace";
import { usePendingRestores } from "../../../src/app/hooks/use-pending-restores";
import { useWorktreeSelection } from "../../../src/app/hooks/use-worktree-selection";
import {
	selectedOrScopedDispatch,
	useAutoRunNavigation,
} from "../../../src/app/hooks/use-auto-run-navigation";
import type { AutoRunJump } from "../../../shared/contracts/auto-runs";
import {
	createAppWorkspacesState,
	appWorkspacesReducer,
	type AppWorkspacesAction,
	type AppWorkspacesState,
} from "../../../src/features/workspace/logic/app-workspaces-state";
import {
	createWorkspaceState,
	type WorkspaceState,
} from "../../../src/features/workspace/logic/workspace-state";
import {
	buildSavedWorkspace,
	mergePendingIntoSaved,
	type PendingRestoreEntry,
} from "../../../src/features/workspace/logic/workspace-persistence";
import {
	PersistedWorktreeSessionSchema,
	WorkspaceSnapshotSchema,
	type PersistedSavedWorkspace,
	type PersistedWorktreeSession,
	type WorkspaceSnapshot,
} from "../../../shared/models/persisted-workspace-state";
import type { Repository } from "../../../shared/models/repository";
import type { Worktree } from "../../../shared/models/worktree";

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

const repo = (rootPath: string): Repository => ({
	id: rootPath,
	name: rootPath.split("/").filter(Boolean).at(-1) ?? rootPath,
	rootPath,
	repoId: null,
});

const worktree = (id: string, isMain: boolean): Worktree => ({
	id,
	repositoryId: "repo",
	branchName: isMain ? "main" : id,
	path: id,
	label: id,
	isMain,
});

function savedWorkspace(
	workspaceId: string,
	rootPath: string,
	worktreeIds: string[],
	selectedWorktreeId: string | null,
): PersistedSavedWorkspace {
	const snapshot: WorkspaceSnapshot = WorkspaceSnapshotSchema.parse({
		repositoryPath: rootPath,
		repoId: null,
		selectedWorktreeId,
		commandPresets: [],
		worktreeSessions: worktreeIds.map((worktreeId) => ({
			worktreeId,
			note: "",
			reviewMode: "files",
			viewerMode: "file",
			selectedFilePath: null,
			selectedChangedFilePath: null,
			activeProcessSessionId: null,
			nextAdHocNumber: 1,
			processSessions: [],
		})),
	});
	return { workspaceId, repositoryPath: rootPath, repoId: null, snapshot };
}

type Harness = {
	options: Parameters<typeof useWorkspaceLifecycle>[0];
	appDispatchLog: AppWorkspacesAction[];
	pending: () => Record<string, PendingRestoreEntry>;
};

function makeHarness(initial: AppWorkspacesState): Harness {
	const appDispatchLog: AppWorkspacesAction[] = [];
	const stateRef: MutableRefObject<AppWorkspacesState> = { current: initial };
	const dispatchAppWorkspaces = (action: AppWorkspacesAction) => {
		appDispatchLog.push(action);
		stateRef.current = appWorkspacesReducer(stateRef.current, action);
	};

	let pendingState: Record<string, PendingRestoreEntry> = {};
	const setPendingRestoreSessions: Dispatch<
		SetStateAction<Record<string, PendingRestoreEntry>>
	> = (updater) => {
		pendingState =
			typeof updater === "function" ? updater(pendingState) : updater;
	};

	const activeStateRef: MutableRefObject<WorkspaceState> = {
		current: createWorkspaceState([]),
	};

	const options: Parameters<typeof useWorkspaceLifecycle>[0] = {
		appWorkspaces: initial,
		appWorkspacesRef: stateRef,
		prevActiveWorkspaceIdRef: { current: initial.activeWorkspaceId },
		activeWorkspaceStateRef: activeStateRef,
		dispatchAppWorkspaces,
		dispatch: vi.fn(),
		savedSnapshot: null,
		savedDormantWorkspaces: [],
		setSavedSnapshot: vi.fn(),
		setRestorePreference: vi.fn(),
		setPendingRestoreSessions,
		persistRestorePreference: vi.fn(),
		setStartupMode: vi.fn(),
		setStartupError: vi.fn(),
		setError: vi.fn(),
		setRestoreWarning: vi.fn(),
		setWorkspacePickerOpen: vi.fn(),
		createSession: createSessionMock,
		sendInput: vi.fn(),
		adoptSession: vi.fn(),
		resetDefaultShellEnsured: vi.fn(),
		agentResume: "auto",
	};

	return { options, appDispatchLog, pending: () => pendingState };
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
		const saved = savedWorkspace(
			"workspace:repoB",
			"/repos/repoB",
			["/repos/repoB", "/repos/repoB-feature"],
			"/repos/repoB-feature",
		);
		for (const session of saved.snapshot.worktreeSessions) {
			session.processSessions = [
				{
					id: `saved:${session.worktreeId}`,
					origin: "adHoc",
					presetId: null,
					label: "zsh",
					command: null,
					pinned: false,
					terminalSessionId: null,
					resumeCommand: null,
				},
			];
		}
		let registry = createAppWorkspacesState();
		registry = appWorkspacesReducer(registry, {
			type: "workspace/register",
			workspace: {
				workspaceId: "workspace:repoB",
				repository: repo("/repos/repoB"),
				worktrees: [],
				workspaceState: null,
				persistedSnapshot: saved,
				hydrationState: "dormant",
				loadError: null,
			},
		});
		openRepositoryMock.mockResolvedValueOnce({
			workspaceId: "workspace:repoB",
			repository: repo("/repos/repoB"),
		});
		listWorktreesMock.mockResolvedValueOnce([
			worktree("/repos/repoB", true),
			worktree("/repos/repoB-feature", false),
		]);
		const { options, pending } = makeHarness(registry);
		const { result } = renderHook(() => useWorkspaceLifecycle(options));

		await result.current.activateWorkspace("workspace:repoB");

		expect(
			options.activeWorkspaceStateRef.current.sessionsByWorktreeId[
				"/repos/repoB-feature"
			].processSessionIds,
		).toHaveLength(1);
		expect(
			options.activeWorkspaceStateRef.current.processSessionsById[
				"saved:/repos/repoB-feature"
			].terminalSessionId,
		).toBe("reopened");
		expect(Object.keys(pending())).toEqual(["/repos/repoB"]);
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

	/** Each saved session has a note and one terminal. */
	function savedWithTerminals(
		...args: Parameters<typeof savedWorkspace>
	): PersistedSavedWorkspace {
		const saved = savedWorkspace(...args);
		for (const session of saved.snapshot.worktreeSessions) {
			session.note = `saved ${session.worktreeId}`;
			session.processSessions = [
				{
					id: `p:${session.worktreeId}`,
					origin: "adHoc",
					presetId: null,
					label: "zsh",
					command: null,
					pinned: false,
					terminalSessionId: null,
					resumeCommand: null,
				},
			];
		}
		return saved;
	}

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
			const {
				pendingRestoreSessions: pending,
				pendingRestoreSessionsRef,
				setPendingRestoreSessions,
			} = usePendingRestores();
			const [savedSnapshot, setSavedSnapshot] =
				useState<WorkspaceSnapshot | null>(null);
			const removal = useWorkspaceRemoval({
				appWorkspaces: workspaces.appWorkspaces,
				dispatchAppWorkspaces: workspaces.dispatchAppWorkspaces,
				stopSession: vi.fn(async () => {}),
				removeSession: vi.fn(),
			});
			const lifecycle = useWorkspaceLifecycle({
				...makeHarness(workspaces.appWorkspaces).options,
				savedSnapshot,
				setSavedSnapshot,
				setWorkspacePickerOpen,
				appWorkspacesRef: workspaces.appWorkspacesRef,
				prevActiveWorkspaceIdRef: workspaces.prevActiveWorkspaceIdRef,
				activeWorkspaceStateRef: workspaces.activeWorkspaceStateRef,
				dispatchAppWorkspaces: workspaces.dispatchAppWorkspaces,
				dispatch: workspaces.dispatch,
				setPendingRestoreSessions,
			});
			const selection = useWorktreeSelection({
				activeWorkspaceId: workspaces.activeWorkspaceId,
				worktrees: workspaces.worktrees,
				workspaceState: workspaces.workspaceState,
				appWorkspacesRef: workspaces.appWorkspacesRef,
				prevActiveWorkspaceIdRef: workspaces.prevActiveWorkspaceIdRef,
				activeWorkspaceStateRef: workspaces.activeWorkspaceStateRef,
				pendingRestoreSessionsRef,
				setPendingRestoreSessions,
				dispatch: workspaces.dispatch,
				activateWorkspace: lifecycle.activateWorkspace,
				recreatePersistedProcesses: lifecycle.recreatePersistedProcesses,
				agentResume: "auto",
			});
			const navigation = useAutoRunNavigation({
				rows: [],
				whisperStates: new Map(),
				getWorkspaceStateById: workspaces.getWorkspaceStateById,
				pendingRestoreSessions: pending,
				selectWorktree: selection.handleSelectSidebarWorktree,
				selectMainWorktree: selection.handleSelectMainWorktree,
				dispatchTo: selectedOrScopedDispatch(
					workspaces.prevActiveWorkspaceIdRef,
					workspaces.dispatch,
					workspaces.createScopedWorkspaceDispatch,
				),
				workAreaWidth: 1200,
				requestTerminalFocus,
				openRunInOverlay: vi.fn(),
				closeInsights,
			});
			return { workspaces, lifecycle, removal, navigation, pending };
		});
		const now = () => hook.result.current;
		const registerDormant = (persistedSnapshot: PersistedSavedWorkspace) =>
			now().workspaces.dispatchAppWorkspaces({
				type: "workspace/register",
				workspace: {
					workspaceId: persistedSnapshot.workspaceId,
					repository: repo(persistedSnapshot.repositoryPath),
					worktrees: [],
					workspaceState: null,
					persistedSnapshot,
					hydrationState: "dormant",
					loadError: null,
				},
			});
		act(() => {
			const { dispatchAppWorkspaces } = now().workspaces;
			const trees = [worktree(MAIN_A, true), worktree(OTHER_A, false)];
			dispatchAppWorkspaces({
				type: "workspace/register",
				workspace: {
					workspaceId: A,
					repository: repo(MAIN_A),
					worktrees: trees,
					workspaceState: createWorkspaceState(trees),
					persistedSnapshot: null,
					hydrationState: "active",
					loadError: null,
				},
			});
			registerDormant(saved);
			dispatchAppWorkspaces({ type: "workspace/select", workspaceId: A });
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
					registerDormant(
						savedWithTerminals(id, rootPath, worktreeIds, worktreeIds[0]),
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
			remove: async () => {
				const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
				await act(() => now().removal.handleRemoveWorkspace(B));
				confirm.mockRestore();
			},
			add: () => act(() => now().lifecycle.handleLoadPath(MAIN_B)),
			/** Adds a path without a wait for its saved terminals. */
			beginAdd: async (path = MAIN_B) => {
				let done!: Promise<void>;
				await act(async () => {
					done = now().lifecycle.handleLoadPath(path);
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
			type: (worktreeId: string, note: string) =>
				act(() => setNote(worktreeId, note)),
			finish: () => act(async () => finishReopening()),
			/** What the next save writes for a worktree of B. */
			savedNote: (worktreeId: string) =>
				mergePendingIntoSaved(
					buildSavedWorkspace(B, MAIN_B, null, stored(B)),
					Object.values(now().pending)
						.filter((entry) => entry.workspaceId === B)
						.map((entry) => entry.session),
				).snapshot.worktreeSessions.find(
					(session) => session.worktreeId === worktreeId,
				)?.note,
			/** Note and terminals, in the stored state and in the active ref. */
			expectSession(
				worktreeId: string,
				note: string,
				terminal: string,
				workspaceId = B,
			) {
				const states = [stored(workspaceId)];
				if (this.active() === workspaceId) {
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

			if (early) await app.selectRow(B, FEATURE_B);
			await app.finish();
			if (!early) await app.selectRow(B, FEATURE_B);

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
			app.expectSession(MAIN_B, `saved ${MAIN_B}`, "t2");
		},
	);

	it("a jump does not reopen a session the operator has opened meanwhile", async () => {
		const app = setup();
		await app.jump(B);

		await app.selectRow(B, MAIN_B);
		app.type(MAIN_B, "typed");
		await app.finish();

		app.expectSession(MAIN_B, "typed", "t2");
		expect(createSessionMock).toHaveBeenCalledTimes(2);
		expect(app.closeInsights).toHaveBeenCalledTimes(1);
	});

	it.each<[string, (app: App) => Promise<void>]>([
		[
			"restored at the start, then removed and added again",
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
			async (app) => {
				await app.jump(B);
				await app.finish();
				await app.remove();
				await app.add();
			},
		],
	])(
		"a session opens again once its workspace was %s",
		async (_name, openAndReturn) => {
			const app = setup();
			await openAndReturn(app);

			await app.selectRow(B, MAIN_B);
			app.expectSession(MAIN_B, `saved ${MAIN_B}`, "t4");

			app.type(MAIN_B, "typed later");
			expect(app.savedNote(MAIN_B)).toBe("typed later");
		},
	);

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

			app.expectSession(MAIN_B, "typed", "t2");
			app.expectSession(FEATURE_B, `saved ${FEATURE_B}`, "t1");
			expect(createSessionMock).toHaveBeenCalledTimes(2);
		},
	);

	it("two jumps that load the workspace at once open each saved session once", async () => {
		const app = setup();
		await app.jump(B, B);
		app.type(FEATURE_B, "typed");
		await app.finish();

		app.expectSession(FEATURE_B, "typed", "t1");
		app.expectSession(MAIN_B, `saved ${MAIN_B}`, "t2");
		expect(app.stored(B).selectedWorktreeId).toBe(MAIN_B);
		expect(createSessionMock).toHaveBeenCalledTimes(2);
	});

	it("a jump to the selected workspace keeps what is typed but not rendered yet", async () => {
		const app = setup();
		await app.jump(B);
		await app.finish();
		await act(async () => {
			app.setNote(MAIN_B, "typed");
			const result = await app.load(B);
			expect(result?.workspaceState.sessionsByWorktreeId[MAIN_B].note).toBe(
				"typed",
			);
			app.setNote(FEATURE_B, "typed too");
		});
		app.expectSession(MAIN_B, "typed", "t2");
		app.expectSession(FEATURE_B, "typed too", "t1");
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
		app.expectSession(MAIN_B, `saved ${MAIN_B}`, "t2");
		expect(createSessionMock).toHaveBeenCalledTimes(2);
		expect(app.active()).toBe(B);
		expect(app.listed()).toEqual([A, B]);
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
		app.expectSession(FEATURE_B, `saved ${FEATURE_B}`, "t1");
		expect(app.savedNote(MAIN_B)).toBe(`saved ${MAIN_B}`);
		expect(createSessionMock).toHaveBeenCalledTimes(1);
	});

	/** The repository reports its path as it was typed. */
	const openAsTyped = (workspaceId: string) =>
		openRepositoryMock.mockImplementation(async (path: string) => ({
			workspaceId,
			repository: repo(path),
		}));
	const spellings = [
		["as it was saved", MAIN_B],
		["spelled another way", `${MAIN_B}/`],
	];

	it.each(spellings)(
		"a workspace that is not loaded gets its saved sessions when its path is added (%s)",
		async (_name, path) => {
			openAsTyped(B);
			const app = setup();
			const { done } = await app.beginAdd(path);
			await app.finish();
			await done;

			expect(app.active()).toBe(B);
			app.expectSession(FEATURE_B, `saved ${FEATURE_B}`, "t1");
			await app.selectRow(B, MAIN_B);
			app.expectSession(MAIN_B, `saved ${MAIN_B}`, "t2");
			expect(app.setWorkspacePickerOpen.mock.calls).toEqual([[false]]);
			// Would take the review comments from the worktrees.
			expect(rebaseWorktreeIdsMock).not.toHaveBeenCalled();
		},
	);

	it("a workspace whose folder has moved gets its saved sessions when the new path is added", async () => {
		const moved = "/moved/repoB";
		openRepositoryMock.mockImplementation(async (path: string) => {
			if (path !== moved) throw new Error("gone");
			return { workspaceId: B, repository: repo(moved) };
		});
		listWorktreesMock.mockResolvedValue([worktree(moved, true)]);
		const app = setup(MAIN_B);
		const { done } = await app.beginAdd(moved);
		await app.finish();
		await done;

		app.expectSession(moved, `saved ${MAIN_B}`, "t1");
		expect(app.entry(B).repository.rootPath).toBe(moved);
		expect(app.listed()).toEqual([A, B]);
	});

	it("a workspace saved under another id gets its saved sessions when its path is added", async () => {
		const NEW_B = "workspace:repoB-new";
		openAsTyped(NEW_B);
		const app = setup();
		const { done } = await app.beginAdd(`${MAIN_B}/`);
		await app.finish();
		await done;

		expect(app.listed()).toEqual([A, NEW_B]);
		expect(app.active()).toBe(NEW_B);
		app.expectSession(FEATURE_B, `saved ${FEATURE_B}`, "t1", NEW_B);
	});

	it.each(spellings)(
		"a loaded workspace keeps its notes and terminals when its path is added (%s)",
		async (_name, path) => {
			openAsTyped(B);
			const app = setup();
			await app.activate();
			await app.finish();
			await app.selectRow(B, MAIN_B);
			app.type(MAIN_B, "typed");
			await app.selectRow(A, OTHER_A);

			await app.beginAdd(path);

			expect(app.active()).toBe(B);
			app.expectSession(MAIN_B, "typed", "t2");
			app.expectSession(FEATURE_B, `saved ${FEATURE_B}`, "t1");
			expect(createSessionMock).toHaveBeenCalledTimes(2);
		},
	);

	it("a loaded workspace is shown at the new path when that is added", async () => {
		const moved = "/moved/repoB";
		openAsTyped(B);
		const app = setup();
		await app.activate();
		await app.finish();
		await app.selectRow(A, OTHER_A);
		listWorktreesMock.mockResolvedValue([worktree(moved, true)]);

		await app.beginAdd(moved);

		expect(app.entry(B).repository.rootPath).toBe(moved);
		expect(Object.keys(app.stored(B).sessionsByWorktreeId)).toEqual([moved]);
	});

	it.each<[string, (app: App) => Promise<unknown>]>([
		["the operator", (app) => app.load(B)],
		["the background", (app) => app.hydrate(B)],
	])(
		"an entry whose repository is loaded under another id goes away (%s)",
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

			expect(app.listed()).toEqual([A]);
			expect(app.active()).toBe(A);
			expect(app.stored(A).sessionsByWorktreeId[MAIN_A].note).toBe("typed");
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

	it.each([
		["before the background begins", false],
		["while the background loads it", true],
	])(
		"a background load goes on when the operator's load fails (%s)",
		async (_name, backgroundFirst) => {
			const app = setup();
			let operatorsOpening!: ReturnType<typeof holdOpening>;
			let backgroundsOpening: ReturnType<typeof holdOpening> | undefined;
			let done!: Promise<boolean>;
			let reported: unknown;
			const operator = () =>
				act(async () => {
					operatorsOpening = holdOpening();
					void app.load(B).catch((error) => (reported = error));
				});
			const background = () =>
				act(async () => {
					if (backgroundFirst) backgroundsOpening = holdOpening();
					done = app.hydrate(B);
				});
			for (const begin of backgroundFirst
				? [background, operator]
				: [operator, background]) {
				await begin();
			}
			await backgroundsOpening?.succeed(B, MAIN_B);

			await operatorsOpening.fail("busy");

			await expect(done).resolves.toBe(true);
			expect(reported).toEqual(new Error("busy"));
			expect(app.entry(B).loadError).toBeNull();
			expect(app.active()).toBe(A);
			expect(app.savedNote(FEATURE_B)).toBe(`saved ${FEATURE_B}`);
			await app.jump(B);
			await app.finish();
			app.expectSession(MAIN_B, `saved ${MAIN_B}`, "t1");
			expect(createSessionMock).toHaveBeenCalledTimes(1);
		},
	);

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
		app.expectSession(MAIN_B, `saved ${MAIN_B}`, "t2");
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
		expect(opened(C)).toEqual([`p:${MAIN_C}`]);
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
		// With no selected session to reopen, the load ends without a wait.
		const app = setup(null);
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
		expect(Object.keys(harness.pending())).toEqual([
			"/repos/repoB",
			"/repos/repoB-feature",
		]);
		// Entries are tagged with the reopened workspace id.
		expect(harness.pending()["/repos/repoB"].workspaceId).toBe(
			"workspace:repoB",
		);
		expect(createSessionMock).not.toHaveBeenCalled();
	});

	it("returns true without dispatching when the workspace is already live", async () => {
		const harness = makeHarness(baseRegistry());
		// Re-register B as live.
		harness.options.appWorkspacesRef.current = appWorkspacesReducer(
			harness.options.appWorkspacesRef.current,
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
					hydrationState: "inactiveLive",
					loadError: null,
				},
			},
		);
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
			harness.options.appWorkspacesRef.current = appWorkspacesReducer(
				harness.options.appWorkspacesRef.current,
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
		// The pending map must not be touched either — activateWorkspace owns
		// this workspace's state now.
		expect(harness.pending()).toEqual({});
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
			harness.options.appWorkspacesRef.current = appWorkspacesReducer(
				harness.options.appWorkspacesRef.current,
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

describe("activateWorkspace — pending-restore-map pruning (R2)", () => {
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

		// Workspace A: dormant, with a two-session persisted snapshot — activating
		// it re-hydrates and re-populates ITS pending entries.
		let state = createAppWorkspacesState();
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
		// pending (unvisited) entry sitting in the shared map.
		state = appWorkspacesReducer(state, {
			type: "workspace/register",
			workspace: {
				workspaceId: "workspace:repoC",
				repository: repo("/repos/repoC"),
				worktrees: [worktree("/repos/repoC", true)],
				workspaceState: createWorkspaceState([worktree("/repos/repoC", true)]),
				persistedSnapshot: null,
				hydrationState: "inactiveLive",
				loadError: null,
			},
		});

		const harness = makeHarness(state);

		// Seed the shared pending map as if background hydration already ran:
		// a stale entry for A (from a previous, now-superseded hydration) and a
		// live entry for C.
		harness.options.setPendingRestoreSessions({
			"/repos/repoA-stale": {
				workspaceId: "workspace:repoA",
				session: pendingSession("/repos/repoA-stale"),
			},
			"/repos/repoC": {
				workspaceId: "workspace:repoC",
				session: pendingSession("/repos/repoC"),
			},
		});

		const { result } = renderHook(() => useWorkspaceLifecycle(harness.options));
		await result.current.activateWorkspace("workspace:repoA");

		const pending = harness.pending();
		// C's entry must survive untouched — activating A must not wipe it.
		expect(pending["/repos/repoC"]?.workspaceId).toBe("workspace:repoC");
		// A's stale entry is gone, replaced by the fresh hydration's own entries.
		expect(pending["/repos/repoA-stale"]).toBeUndefined();
		// A's fresh pending entry (the non-selected feature worktree) is present,
		// tagged to the reopened workspace id.
		expect(pending["/repos/repoA-feature"]?.workspaceId).toBe(
			"workspace:repoA",
		);
	});
});
