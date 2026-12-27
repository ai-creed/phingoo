import { act, renderHook } from "@testing-library/react";
import {
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	onTestFinished,
	vi,
} from "vitest";
import {
	skipAutoRunReports,
	useAutoRunNavigation,
} from "../../../src/app/hooks/use-auto-run-navigation";
import { useActiveWorkspace } from "../../../src/app/hooks/use-active-workspace";
import { useWorkspaceLifecycle } from "../../../src/app/hooks/use-workspace-lifecycle";
import { useWorktreeSelection } from "../../../src/app/hooks/use-worktree-selection";
import {
	__resetInlineEditorRegistry,
	registerInlineEditor,
} from "../../../src/features/viewer/inline-editor-registry";
import { useWhisperState } from "../../../src/features/workflows/hooks/use-whisper-state";
import {
	PersistedWorktreeSessionSchema,
	type PersistedWorktreeSession,
} from "../../../shared/models/persisted-workspace-state";
import {
	createWorkspaceState,
	workspaceReducer,
	type WorkspaceAction,
	type WorkspaceState,
} from "../../../src/features/workspace/logic/workspace-state";
import type {
	AutoRunJump,
	AutoRunRow,
} from "../../../shared/contracts/auto-runs";
import type { WhisperWorktreeState } from "../../../shared/models/ecosystem-plugin";
import type { ProcessSession } from "../../../shared/models/process-session";
import type { Worktree } from "../../../shared/models/worktree";
import { changesNothing, pictureOf } from "../helpers/changes-nothing";
import { lifecycleOptions } from "../helpers/workspace-lifecycle-options";
import { makeRow } from "../plugins/helpers/make-auto-run-json";

vi.mock("../../../src/features/terminals/logic/shell-event-logger", () => ({
	logRendererShellEvent: vi.fn(() => Promise.resolve()),
}));
vi.mock("../../../src/app/logging/log-binding-change", () => ({
	logBindingChange: vi.fn(() => Promise.resolve()),
}));

const RUN_ID = "ar_20261226000000_abc";

const worktree = (id: string, isMain: boolean): Worktree => ({
	id,
	repositoryId: "repo",
	branchName: id,
	path: `/repos/${id}`,
	label: id,
	isMain,
});

const WORKTREES: Record<string, Worktree[]> = {
	"ws-1": [worktree("main-1", true), worktree("wt-1", false)],
	"ws-2": [worktree("main-2", true), worktree("wt-2", false)],
};

function terminalProcess(id: string, worktreeId: string): ProcessSession {
	return {
		id,
		workspaceId: "ws",
		worktreeId,
		terminalSessionId: `t-${id}`,
		origin: "adHoc",
		presetId: null,
		label: id,
		command: null,
		status: "running",
		lastActivityAt: null,
		lastOutputPreview: null,
		exitCode: null,
		pinned: false,
		attentionState: "idle",
		agentAttentionReasons: {},
		agentAttentionClearedAt: null,
		agentDetected: false,
		provider: null,
	} as ProcessSession;
}

/** Each worktree `wt-N` holds two slotted terminals and one floating shell. */
function loadedState(workspaceId: string): WorkspaceState {
	const worktreeId = WORKTREES[workspaceId][1].id;
	const n = workspaceId.slice(-1);
	const actions: WorkspaceAction[] = [
		{
			type: "session/registerProcess",
			worktreeId,
			process: terminalProcess(`slot${n}`, worktreeId),
		},
		{
			type: "session/registerProcess",
			worktreeId,
			process: terminalProcess(`other${n}`, worktreeId),
		},
		{
			type: "session/registerFloatingShell",
			worktreeId,
			process: terminalProcess(`float${n}`, worktreeId),
		},
		{
			type: "session/minimizeFloatingShell",
			worktreeId,
			processId: `float${n}`,
		},
	];
	return actions.reduce(
		workspaceReducer,
		createWorkspaceState(WORKTREES[workspaceId]),
	);
}

function runAt(workspaceId: string, worktreeId: string): AutoRunRow {
	return makeRow({
		run: { id: RUN_ID },
		workspace: { workspaceId, name: workspaceId, worktreeId },
	});
}

function registration(workspaceId: string, state: WorkspaceState | null) {
	return {
		type: "workspace/register" as const,
		workspace: {
			workspaceId,
			repository: {
				id: workspaceId,
				name: workspaceId,
				rootPath: `/repos/${workspaceId}`,
				repoId: null,
			},
			worktrees: state ? WORKTREES[workspaceId] : [],
			workspaceState: state,
			persistedSnapshot: null,
			hydrationState: state ? ("active" as const) : ("dormant" as const),
			loadError: null,
		},
	};
}

let pushJump: ((target: AutoRunJump) => void) | null;
let openRunAnswer: "overlay" | "window";
const unsubscribeJump = vi.fn();

beforeEach(() => {
	pushJump = null;
	openRunAnswer = "overlay";
	unsubscribeJump.mockClear();
	(window as unknown as { phingoo: unknown }).phingoo = {
		autoRuns: {
			openRun: vi.fn(async () => ({ target: openRunAnswer })),
			onJump: (cb: (target: AutoRunJump) => void) => {
				pushJump = cb;
				return unsubscribeJump;
			},
		},
	};
});

afterEach(() => {
	delete (window as unknown as { phingoo?: unknown }).phingoo;
	__resetInlineEditorRegistry();
	document.body.innerHTML = "";
});

type Setup = {
	rows?: AutoRunRow[];
	/** Of ws-1. */
	pending?: PersistedWorktreeSession[];
	workAreaWidth?: number | null;
	dormant?: boolean;
	activate?: () => Promise<never>;
};

type Props = {
	rows: AutoRunRow[];
	whisper?: (WhisperWorktreeState & { stale?: boolean })[];
};

function setup(options: Setup = {}) {
	const spies = {
		requestTerminalFocus: vi.fn(),
		openRunInOverlay: vi.fn(),
		closeInsights: vi.fn(),
		showError: vi.fn(),
	};
	const hook = renderHook(
		({ rows, whisper = [] }: Props) => {
			const workspaces = useActiveWorkspace();
			const lifecycle = useWorkspaceLifecycle(lifecycleOptions(workspaces));
			const activateWorkspace: typeof lifecycle.activateWorkspace = async (
				workspaceId,
				...steps
			) => {
				if (options.activate) return options.activate();
				const target =
					workspaces.appWorkspacesRef.current.workspacesById[workspaceId];
				if (target && !target.workspaceState) {
					workspaces.dispatchAppWorkspaces(
						registration(workspaceId, loadedState(workspaceId)),
					);
				}
				return lifecycle.activateWorkspace(workspaceId, ...steps);
			};
			const selection = useWorktreeSelection({
				...workspaces,
				...lifecycle,
				activateWorkspace,
				listRunning: async (workspaceId) => () => [
					{
						id: "t-without-a-pane",
						workspaceId,
						worktreeId: "wt-2",
						cwd: "/repos/wt-2",
						status: "running",
						exitCode: null,
					},
				],
			});
			const navigation = useAutoRunNavigation({
				rows,
				whisperStates: new Map(
					whisper.map((state) => [state.worktreeId, state]),
				),
				getWorkspaceStateById: workspaces.getWorkspaceStateById,
				selectWorktree: selection.handleSelectSidebarWorktree,
				selectMainWorktree: selection.handleSelectMainWorktree,
				selectTerminal: selection.handleSelectTerminal,
				dispatchTo: workspaces.createScopedWorkspaceDispatch,
				workAreaWidth:
					options.workAreaWidth === undefined ? 1200 : options.workAreaWidth,
				...spies,
			});
			return { workspaces, navigation };
		},
		{ initialProps: { rows: options.rows ?? [] } as Props },
	);
	act(() => {
		const { dispatchAppWorkspaces } = hook.result.current.workspaces;
		dispatchAppWorkspaces(
			registration("ws-1", {
				...loadedState("ws-1"),
				pendingRestoreSessions: options.pending ?? [],
			}),
		);
		dispatchAppWorkspaces(
			registration("ws-2", options.dormant ? null : loadedState("ws-2")),
		);
		dispatchAppWorkspaces({ type: "workspace/select", workspaceId: "ws-1" });
	});
	const workspaces = () => hook.result.current.workspaces.appWorkspaces;
	return {
		...hook,
		...spies,
		active: () => workspaces().activeWorkspaceId,
		picture: () => ({
			...pictureOf(workspaces()),
			focused: spies.requestTerminalFocus.mock.calls.length,
			closed: spies.closeInsights.mock.calls.length,
		}),
		state: (workspaceId: string) =>
			workspaces().workspacesById[workspaceId].workspaceState!,
		session: (workspaceId: string, worktreeId: string) =>
			workspaces().workspacesById[workspaceId].workspaceState!
				.sessionsByWorktreeId[worktreeId],
		dispatchIn: (workspaceId: string, ...actions: WorkspaceAction[]) =>
			act(() => {
				const dispatch =
					hook.result.current.workspaces.createScopedWorkspaceDispatch(
						workspaceId,
					);
				actions.forEach(dispatch);
			}),
		selectRow: (workspaceId: string, worktreeId: string) =>
			act(() =>
				hook.result.current.navigation.selectRow(workspaceId, worktreeId),
			),
		jump: (target: AutoRunJump) => act(async () => pushJump!(target)),
	};
}

const terminalJump = (
	workspaceId: string,
	terminalSessionId: string,
): AutoRunJump => ({ kind: "terminal", workspaceId, terminalSessionId });

describe("selecting a sidebar row", () => {
	it("a marked row without terminals opens the run and selects nothing", async () => {
		const app = setup({ rows: [runAt("ws-2", "main-2")] });

		await app.selectRow("ws-2", "main-2");

		expect(app.openRunInOverlay).toHaveBeenCalledWith(RUN_ID);
		expect(app.active()).toBe("ws-1");
		expect(app.state("ws-2").selectedWorktreeId).toBe("main-2");
		expect(app.state("ws-1").selectedWorktreeId).toBe("main-1");
	});

	it("a marked row with a terminal, and an unmarked row, select the session", async () => {
		const app = setup({ rows: [runAt("ws-1", "wt-1")] });

		await app.selectRow("ws-1", "wt-1");
		expect(app.state("ws-1").selectedWorktreeId).toBe("wt-1");
		await app.selectRow("ws-2", "wt-2");

		expect(app.active()).toBe("ws-2");
		expect(app.state("ws-2").selectedWorktreeId).toBe("wt-2");
		expect(app.openRunInOverlay).not.toHaveBeenCalled();
	});

	it("a row of the selected workspace is selected within the click itself", async () => {
		const app = setup();

		await act(async () => {
			const done = app.result.current.navigation.selectRow("ws-1", "wt-1");
			expect(
				app.result.current.workspaces.activeWorkspaceStateRef.current
					.selectedWorktreeId,
			).toBe("wt-1");
			await done;
		});
	});

	it("a marked row whose terminals are still to be restored selects the session", async () => {
		const saved = PersistedWorktreeSessionSchema.parse({
			worktreeId: "main-1",
			note: "",
			reviewMode: "files",
			viewerMode: "file",
			selectedFilePath: null,
			selectedChangedFilePath: null,
			activeProcessSessionId: null,
			nextAdHocNumber: 2,
			processSessions: [
				{
					id: "saved",
					origin: "adHoc",
					presetId: null,
					label: "zsh",
					command: null,
					pinned: false,
				},
			],
		});
		const app = setup({
			rows: [runAt("ws-1", "main-1")],
			pending: [saved],
		});
		app.dispatchIn("ws-1", {
			type: "session/selectWorktree",
			worktreeId: "wt-1",
		});

		await app.selectRow("ws-1", "main-1");

		expect(app.state("ws-1").selectedWorktreeId).toBe("main-1");
		expect(app.openRunInOverlay).not.toHaveBeenCalled();
	});
});

describe("opening a run", () => {
	it("openRun uses the overlay only when main says so", async () => {
		const app = setup();
		openRunAnswer = "window";

		await act(async () => app.result.current.navigation.openRun(RUN_ID));

		expect(window.phingoo!.autoRuns.openRun).toHaveBeenCalledWith(RUN_ID);
		expect(app.openRunInOverlay).not.toHaveBeenCalled();
	});

	it("the overlay is not opened over a rename that a double-click started", async () => {
		const app = setup();
		const input = document.createElement("input");
		input.className = "shell-sidebar__rename-input";
		document.body.appendChild(input);
		input.focus();

		await act(async () => app.result.current.navigation.openRun(RUN_ID));

		expect(app.openRunInOverlay).not.toHaveBeenCalled();
		expect(document.activeElement).toBe(input);
	});
});

describe("jumping", () => {
	it("jumps to a slotted and to a floating terminal", async () => {
		const app = setup();
		app.dispatchIn(
			"ws-1",
			{
				type: "session/selectProcess",
				worktreeId: "wt-1",
				processId: "other1",
			},
			{
				type: "session/expandFloatingShell",
				worktreeId: "wt-1",
				processId: "float1",
			},
		);

		await app.jump(terminalJump("ws-1", "t-slot1"));

		expect(app.state("ws-1").selectedWorktreeId).toBe("wt-1");
		expect(app.session("ws-1", "wt-1").activeProcessSessionId).toBe("slot1");
		expect(app.session("ws-1", "wt-1").expandedFloatingShellId).toBeNull();
		expect(app.requestTerminalFocus).toHaveBeenLastCalledWith("t-slot1");
		expect(app.closeInsights).toHaveBeenCalledTimes(1);

		await app.jump(terminalJump("ws-2", "t-float2"));

		expect(app.active()).toBe("ws-2");
		expect(app.state("ws-2").selectedWorktreeId).toBe("wt-2");
		expect(app.session("ws-2", "wt-2").expandedFloatingShellId).toBe("float2");
		expect(app.requestTerminalFocus).toHaveBeenLastCalledWith("t-float2");
		expect(app.closeInsights).toHaveBeenCalledTimes(2);
	});

	it("cancels the code lookups of every editor, unless it is refused", async () => {
		const editors = [{ trigger: vi.fn() }, { trigger: vi.fn() }];
		vi.stubGlobal("monaco", { editor: { getEditors: () => editors } });
		onTestFinished(() => void vi.unstubAllGlobals());
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const app = setup();

		await app.jump(terminalJump("ws-1", "t-gone"));
		for (const { trigger } of editors) expect(trigger).not.toHaveBeenCalled();

		await app.jump(terminalJump("ws-1", "t-slot1"));
		for (const { trigger } of editors) {
			expect(trigger).toHaveBeenCalledExactlyOnceWith(
				"jump",
				"editor.cancelOperation",
				null,
			);
		}
	});

	it.each([
		["ws-1", 879, false],
		["ws-2", 879, false],
		["ws-1", 880, true],
		["ws-2", 880, true],
		["ws-1", null, true],
		["ws-2", null, true],
	] as const)(
		"the jump uncovers the terminals (%s, width %s, viewer stays open: %s)",
		async (workspaceId, workAreaWidth, viewerOpen) => {
			const app = setup({ workAreaWidth });
			const worktreeId = `wt-${workspaceId.slice(-1)}`;
			app.dispatchIn(
				workspaceId,
				{ type: "session/openViewer", worktreeId },
				{ type: "session/setViewerFull", worktreeId, full: true },
			);

			await app.jump(
				terminalJump(workspaceId, `t-slot${workspaceId.slice(-1)}`),
			);

			expect(app.active()).toBe(workspaceId);
			expect(app.state(workspaceId).selectedWorktreeId).toBe(worktreeId);
			expect(app.session(workspaceId, worktreeId)).toMatchObject({
				viewerFull: false,
				viewerOpen,
			});
		},
	);

	it.each([
		["loaded", false],
		["not loaded", true],
	])(
		"a jump to a workspace selects its main session and closes insights (%s)",
		async (_name, dormant) => {
			const app = setup({ dormant });
			if (!dormant) {
				app.dispatchIn("ws-2", {
					type: "session/selectWorktree",
					worktreeId: "wt-2",
				});
			}

			await app.jump({ kind: "workspace", workspaceId: "ws-2" });

			expect(app.active()).toBe("ws-2");
			expect(app.state("ws-2").selectedWorktreeId).toBe("main-2");
			expect(app.closeInsights).toHaveBeenCalledTimes(1);
			expect(app.requestTerminalFocus).not.toHaveBeenCalled();
		},
	);

	it("a jump to a workspace this window does not have, or a terminal without a pane, says so and changes nothing", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const app = setup();
		const requestSwitch = vi.fn(async () => "proceed" as const);
		registerInlineEditor(
			{ workspaceId: "ws-1", worktreeId: "main-1", relativePath: "a.ts" },
			{ requestSwitch, isDirty: () => true },
		);

		await changesNothing(app, async () => {
			await app.jump({ kind: "workspace", workspaceId: "fallback" });
			await app.jump(terminalJump("fallback", "t-slot1"));
			await app.jump(terminalJump("ws-2", "t-without-a-pane"));
		});

		expect(app.showError.mock.calls).toEqual([
			[
				"Could not go to the session. Its workspace is not open in this window.",
			],
			[
				"Could not go to the session. Its workspace is not open in this window.",
			],
			["Could not go to the session. Its terminal runs without a pane."],
		]);
		// The dialog would offer to discard edits for a jump that goes nowhere.
		expect(requestSwitch).not.toHaveBeenCalled();
	});

	it("a jump the operator cancels in the dirty-editor dialog changes nothing", async () => {
		const app = setup();
		const requestSwitch = vi.fn(async () => "cancel" as const);
		registerInlineEditor(
			{ workspaceId: "ws-1", worktreeId: "main-1", relativePath: "a.ts" },
			{ requestSwitch, isDirty: () => true },
		);

		await changesNothing(app, async () => {
			await app.jump(terminalJump("ws-1", "t-slot1"));
			await app.jump(terminalJump("ws-2", "t-slot2"));
			await app.jump({ kind: "workspace", workspaceId: "ws-2" });
			await app.jump({ kind: "workspace", workspaceId: "ws-1" });
		});

		expect(requestSwitch).toHaveBeenCalledTimes(4);
		expect(app.showError).not.toHaveBeenCalled();
	});

	it("a workspace that fails to open is reported, not thrown", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const app = setup({
			dormant: true,
			activate: () => Promise.reject(new Error("gone")),
		});

		await changesNothing(app, () =>
			app.jump({ kind: "workspace", workspaceId: "ws-2" }),
		);

		expect(warn).toHaveBeenCalled();
		expect(app.showError.mock.calls).toEqual([
			["Could not go to the session. gone"],
		]);
		warn.mockRestore();
	});

	it("stops listening for jumps when the window closes", () => {
		const app = setup();
		app.unmount();
		expect(unsubscribeJump).toHaveBeenCalled();
	});
});

const workflowState = (
	status: string,
	worktreeId = "wt-1",
): WhisperWorktreeState => ({
	worktreeId,
	collabId: "c1",
	daemonAlive: true,
	liveFeed: "polling",
	bindings: [],
	handoffs: [],
	workflow: {
		workflowId: "wf1",
		workflowType: "sdd",
		specPath: "",
		status,
		currentPhaseIndex: 0,
		phaseName: "implementation",
		currentChainId: null,
		round: null,
		haltReason: status === "halted" ? "boom" : null,
		updatedAt: "t",
	},
	escalation: null,
});

describe("workflow attention", () => {
	const reason = {
		state: "waiting",
		source: "workflow",
		summary: "boom",
		nextAction: null,
		reportedAt: 1,
		receivedAt: 1,
		expiresAt: null,
	} as const;

	it("no workflow attention is reported for an auto-run worktree", async () => {
		const limitWait = makeRow({
			run: { state: "limit_wait" },
			workspace: { workspaceId: "ws-1", name: "ws-1", worktreeId: "wt-1" },
		});
		const app = setup({ rows: [limitWait] });
		const dispatch = vi.fn();
		let push: ((states: WhisperWorktreeState[]) => void) | null = null;
		const onWhisperStateChanged = (
			cb: (states: WhisperWorktreeState[]) => void,
		) => {
			push = cb;
			return () => {};
		};
		// Built once, as the app subscribes once: the gate must see newer rows.
		const gated = skipAutoRunReports(dispatch, (id) =>
			app.result.current.navigation.isAutoRunWorktree(id),
		);
		renderHook(() =>
			useWhisperState({ onWhisperStateChanged, dispatch: gated }),
		);

		act(() => push!([workflowState("running")]));
		act(() => push!([workflowState("halted")]));
		expect(dispatch).not.toHaveBeenCalled();

		act(() => push!([workflowState("running")]));
		expect(dispatch).toHaveBeenCalledWith(
			expect.objectContaining({
				type: "session/clearSessionAgentAttention",
			}),
		);

		app.rerender({ rows: [] });
		act(() => push!([workflowState("halted")]));
		expect(dispatch).toHaveBeenCalledWith(
			expect.objectContaining({ type: "session/reportAgentAttention" }),
		);
	});

	it("a workflow reason present when the worktree becomes marked is cleared once", () => {
		const app = setup();
		const report: WorkspaceAction = {
			type: "session/reportAgentAttention",
			worktreeId: "wt-2",
			reason,
		};
		app.dispatchIn("ws-2", report);

		app.rerender({ rows: [runAt("ws-2", "wt-2")] });
		expect(
			app.session("ws-2", "wt-2").agentAttentionReasons.workflow,
		).toBeUndefined();
		expect(app.result.current.navigation.clearedReasons).toBe(1);

		app.dispatchIn("ws-2", report);
		app.rerender({ rows: [runAt("ws-2", "wt-2")] });
		expect(
			app.session("ws-2", "wt-2").agentAttentionReasons.workflow,
		).toBeDefined();
		expect(app.result.current.navigation.clearedReasons).toBe(1);
	});

	it.each([
		["the selected workspace", "ws-1", "wt-1"],
		["another workspace", "ws-2", "wt-2"],
	])(
		"a worktree of %s that is no longer an auto-run's shows its workflow's reason at once",
		(_name, workspaceId, worktreeId) => {
			const whisper = [workflowState("halted", worktreeId)];
			const rows = [runAt(workspaceId, worktreeId)];
			const app = setup({ rows });
			const workflowReason = () =>
				app.session(workspaceId, worktreeId).agentAttentionReasons.workflow;
			app.rerender({ rows, whisper });
			expect(workflowReason()).toBeUndefined();

			app.rerender({ rows: [], whisper });
			expect(workflowReason()).toMatchObject({
				state: "waiting",
				summary: "boom",
			});

			app.rerender({ rows, whisper });
			expect(workflowReason()).toBeUndefined();
		},
	);

	it.each([
		["a workflow that runs", [workflowState("running")]],
		["no workflow any more", []],
		[
			"a workflow the last read did not find",
			[{ ...workflowState("halted"), stale: true }],
		],
	])(
		"a worktree that is no longer marked and has %s shows none",
		(_n, whisper) => {
			const rows = [runAt("ws-1", "wt-1")];
			const app = setup({ rows });
			app.rerender({ rows, whisper });
			app.rerender({ rows: [], whisper });
			expect(
				app.session("ws-1", "wt-1").agentAttentionReasons.workflow,
			).toBeUndefined();
		},
	);

	it("a note stays when the mark of an auto-run changes before its workspace is opened and after it is left", async () => {
		const marked = [runAt("ws-2", "wt-2")];
		const whisper = [workflowState("halted", "wt-2")];
		const app = setup({ rows: marked });
		app.rerender({ rows: marked, whisper });
		app.rerender({ rows: [], whisper });

		await app.selectRow("ws-2", "main-2");
		act(() =>
			app.result.current.workspaces.dispatch({
				type: "session/setNote",
				worktreeId: "main-2",
				note: "typed",
			}),
		);
		await app.selectRow("ws-1", "main-1");
		app.rerender({ rows: marked, whisper });

		expect(app.session("ws-2", "main-2").note).toBe("typed");
		expect(
			app.session("ws-2", "wt-2").agentAttentionReasons.workflow,
		).toBeUndefined();
	});

	it("a run whose worktree is gone from the workspace reports nothing", () => {
		const rows = [runAt("ws-1", "removed"), runAt("gone", "wt-9")];
		const whisper = ["removed", "wt-9"].map((id) =>
			workflowState("halted", id),
		);
		const app = setup({ rows });
		app.rerender({ rows, whisper });
		const before = app.state("ws-1");
		app.rerender({ rows: [], whisper });
		expect(app.state("ws-1")).toBe(before);
	});
});
