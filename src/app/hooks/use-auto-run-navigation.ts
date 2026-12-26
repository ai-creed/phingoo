import { useCallback, useEffect, useRef, useState } from "react";
import type { MutableRefObject } from "react";
import type {
	AutoRunJump,
	AutoRunRow,
} from "../../../shared/contracts/auto-runs";
import {
	runOfWorktree,
	worktreeHasTerminals,
} from "../../features/auto-runs/logic/sidebar-runs";
import { COMPANION_MIN_SPLIT_WIDTH } from "../../features/review/logic/companion-layout";
import type {
	WhisperAttentionDispatch,
	WhisperStates,
} from "../../features/workflows/hooks/use-whisper-state";
import { workflowAttention } from "../../features/workflows/logic/workflow-lens";
import type { PendingRestoreEntry } from "../../features/workspace/logic/workspace-persistence";
import type {
	WorkspaceAction,
	WorkspaceState,
} from "../../features/workspace/logic/workspace-state";

type Dispatch = (action: WorkspaceAction) => void;

export type TerminalFocusRequest = { terminalSessionId: string };

export function useTerminalFocusRequest() {
	const [request, setRequest] = useState<TerminalFocusRequest | null>(null);
	const requestTerminalFocus = useCallback(
		(terminalSessionId: string) => setRequest({ terminalSessionId }),
		[],
	);
	const done = useCallback(() => setRequest(null), []);
	// The panes of the requesting render have run their effects by now. A
	// request none of them took must not fire at some unrelated later mount.
	useEffect(() => {
		if (request) setRequest(null);
	}, [request]);
	return { request, requestTerminalFocus, done };
}

/**
 * Right after a workspace switch, and until it has rendered, a scoped dispatch
 * still takes the selected workspace for an inactive one and would write its
 * state from before the switch back over it.
 */
export function selectedOrScopedDispatch(
	selectedWorkspaceIdRef: MutableRefObject<string | null>,
	dispatch: Dispatch,
	createScopedDispatch: (workspaceId: string) => Dispatch,
): (workspaceId: string) => Dispatch {
	return (workspaceId) =>
		workspaceId === selectedWorkspaceIdRef.current
			? dispatch
			: createScopedDispatch(workspaceId);
}

export function skipAutoRunReports(
	dispatch: WhisperAttentionDispatch,
	isAutoRunWorktree: (worktreeId: string) => boolean,
): WhisperAttentionDispatch {
	return (action) => {
		if (
			action.type === "session/reportAgentAttention" &&
			isAutoRunWorktree(action.worktreeId)
		) {
			return;
		}
		dispatch(action);
	};
}

type Options = {
	rows: AutoRunRow[];
	whisperStates: WhisperStates;
	getWorkspaceStateById: (workspaceId: string) => WorkspaceState | null;
	pendingRestoreSessions: Record<string, PendingRestoreEntry>;
	selectWorktree: (workspaceId: string, worktreeId: string) => Promise<boolean>;
	selectMainWorktree: (workspaceId: string) => Promise<boolean>;
	dispatchTo: (workspaceId: string) => Dispatch;
	workAreaWidth: number | null;
	requestTerminalFocus: (terminalSessionId: string) => void;
	openRunInOverlay: (runId: string) => void;
	closeInsights: () => void;
};

async function jumpTo(
	target: AutoRunJump,
	latest: MutableRefObject<Options>,
): Promise<void> {
	if (target.kind === "workspace") {
		if (await latest.current.selectMainWorktree(target.workspaceId)) {
			latest.current.closeInsights();
		}
		return;
	}
	const { workspaceId, worktreeId, terminalSessionId } = target;
	const known = latest.current.getWorkspaceStateById(workspaceId);
	// Selecting a worktree that is gone would leave nothing selected.
	if (known && !known.sessionsByWorktreeId[worktreeId]) return;
	if (!(await latest.current.selectWorktree(workspaceId, worktreeId))) return;

	const {
		getWorkspaceStateById,
		dispatchTo,
		workAreaWidth,
		requestTerminalFocus,
		closeInsights,
	} = latest.current;
	const dispatch = dispatchTo(workspaceId);
	dispatch({ type: "session/setViewerFull", worktreeId, full: false });
	if (workAreaWidth !== null && workAreaWidth < COMPANION_MIN_SPLIT_WIDTH) {
		dispatch({ type: "session/closeViewer", worktreeId });
	}

	const state = getWorkspaceStateById(workspaceId);
	const session = state?.sessionsByWorktreeId[worktreeId];
	const process = Object.values(state?.processSessionsById ?? {}).find(
		(candidate) =>
			candidate.worktreeId === worktreeId &&
			candidate.terminalSessionId === terminalSessionId,
	);
	if (session && process) {
		const processId = process.id;
		if (session.floatingShellIds.includes(processId)) {
			dispatch({
				type: "session/expandFloatingShell",
				worktreeId,
				processId,
			});
		} else {
			dispatch({ type: "session/selectProcess", worktreeId, processId });
			dispatch({ type: "session/markProcessViewed", worktreeId, processId });
			dispatch({
				type: "session/clearProcessAgentAttention",
				worktreeId,
				processId,
				sticky: false,
				clearedAt: Date.now(),
			});
			if (session.expandedFloatingShellId) {
				dispatch({
					type: "session/minimizeFloatingShell",
					worktreeId,
					processId: session.expandedFloatingShellId,
				});
			}
		}
		requestTerminalFocus(terminalSessionId);
	}
	closeInsights();
}

export function useAutoRunNavigation(options: Options) {
	const latest = useRef(options);
	latest.current = options;

	const openRun = useCallback((runId: string) => {
		void window.phingoo?.autoRuns
			?.openRun(runId)
			.then(({ target }) => {
				// A double-click on a marked row's name opens the run with its first
				// click and starts a rename, which the overlay would end by taking
				// the focus.
				const renaming = document.activeElement?.matches(
					".shell-sidebar__rename-input",
				);
				if (target === "overlay" && !renaming) {
					latest.current.openRunInOverlay(runId);
				}
			})
			.catch((error) => console.warn("[auto-runs] open failed", error));
	}, []);

	async function selectRow(
		workspaceId: string,
		worktreeId: string,
	): Promise<void> {
		const {
			rows,
			getWorkspaceStateById,
			pendingRestoreSessions,
			selectWorktree,
		} = latest.current;
		const marked = runOfWorktree(rows, workspaceId, worktreeId);
		if (
			marked &&
			!worktreeHasTerminals(
				getWorkspaceStateById(workspaceId)?.sessionsByWorktreeId[worktreeId],
				pendingRestoreSessions[worktreeId]?.session,
			)
		) {
			openRun(marked.run.id);
			return;
		}
		await selectWorktree(workspaceId, worktreeId);
	}

	const isAutoRunWorktree = useCallback(
		(worktreeId: string) =>
			latest.current.rows.some(
				(row) => row.workspace?.worktreeId === worktreeId,
			),
		[],
	);

	useEffect(
		() =>
			window.phingoo?.autoRuns?.onJump?.((target) => {
				void jumpTo(target, latest).catch((error) =>
					console.warn("[auto-runs] jump failed", error),
				);
			}),
		[],
	);

	// The workspace of each marked worktree.
	const markedRef = useRef(new Map<string, string>());
	const [clearedReasons, setClearedReasons] = useState(0);
	useEffect(() => {
		const { rows, whisperStates, getWorkspaceStateById, dispatchTo } =
			latest.current;
		const sessionOf = (workspaceId: string, worktreeId: string) =>
			getWorkspaceStateById(workspaceId)?.sessionsByWorktreeId[worktreeId];
		const marked = new Map<string, string>();
		for (const { workspace } of rows) {
			const worktreeId = workspace?.worktreeId;
			if (!worktreeId || marked.has(worktreeId)) continue;
			marked.set(worktreeId, workspace.workspaceId);
			if (markedRef.current.has(worktreeId)) continue;
			const session = sessionOf(workspace.workspaceId, worktreeId);
			if (!session?.agentAttentionReasons.workflow) continue;
			dispatchTo(workspace.workspaceId)({
				type: "session/clearSessionAgentAttention",
				worktreeId,
				source: "workflow",
			});
			setClearedReasons((count) => count + 1);
		}
		// Reports follow a change of the workflow, so one that halted or ended
		// while its worktree was marked would never be reported.
		for (const [worktreeId, workspaceId] of markedRef.current) {
			if (marked.has(worktreeId)) continue;
			const state = whisperStates.get(worktreeId);
			if (!state || state.stale) continue;
			const reason = workflowAttention(state, Date.now());
			if (!reason || !sessionOf(workspaceId, worktreeId)) continue;
			dispatchTo(workspaceId)({
				type: "session/reportAgentAttention",
				worktreeId,
				reason,
			});
		}
		markedRef.current = marked;
	}, [options.rows]);

	return { selectRow, openRun, isAutoRunWorktree, clearedReasons };
}
