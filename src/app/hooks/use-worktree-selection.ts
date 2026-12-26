import { useCallback, useRef } from "react";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import type { PersistedWorktreeSession } from "../../../shared/models/persisted-workspace-state";
import type { Worktree } from "../../../shared/models/worktree";
import type { PendingRestoreEntry } from "../../features/workspace/logic/workspace-persistence";
import type {
	WorkspaceAction,
	WorkspaceState,
} from "../../features/workspace/logic/workspace-state";
import type { AppWorkspacesState } from "../../features/workspace/logic/app-workspaces-state";
import { logRendererShellEvent } from "../../features/terminals/logic/shell-event-logger";
import {
	hasInlineEditorsRegistered,
	runInlineEditorDirtyGate,
} from "../../features/viewer/inline-editor-registry";
import { logBindingChange } from "../logging/log-binding-change";
import type { AgentResumeMode } from "../../../shared/models/persisted-settings";

type TargetContext = {
	workspaceId: string;
	worktrees: Worktree[];
	workspaceState: WorkspaceState;
	/** Set by an activation that has just hydrated the workspace. */
	pendingRestoreSessions?: Record<string, PendingRestoreEntry>;
};

type Options = {
	activeWorkspaceId: string | null;
	worktrees: Worktree[];
	workspaceState: WorkspaceState;
	appWorkspacesRef: MutableRefObject<AppWorkspacesState>;
	activeWorkspaceStateRef: MutableRefObject<WorkspaceState>;
	/** The selected workspace, ahead of the render after a switch. */
	prevActiveWorkspaceIdRef: MutableRefObject<string | null>;
	pendingRestoreSessions: Record<string, PendingRestoreEntry>;
	setPendingRestoreSessions: Dispatch<
		SetStateAction<Record<string, PendingRestoreEntry>>
	>;
	dispatch: (action: WorkspaceAction) => void;
	activateWorkspace: (workspaceId: string) => Promise<TargetContext | null>;
	recreatePersistedProcesses: (
		worktree: Worktree,
		sessionSnapshot: PersistedWorktreeSession,
		targetWorkspaceId: string,
		agentResume: AgentResumeMode,
	) => Promise<void>;
	// Task 13: threaded from useSettings().settings.agentResume, the same value
	// passed at every recreatePersistedProcesses call site (see
	// use-workspace-lifecycle.ts's Options for the other three sites).
	agentResume: AgentResumeMode;
};

/** Each handler resolves to false when the selection did not happen. */
export type UseWorktreeSelection = {
	handleSelectWorktree: (
		worktreeId: string,
		targetContext?: TargetContext,
	) => Promise<boolean>;
	handleSelectSidebarWorktree: (
		workspaceId: string,
		worktreeId: string,
	) => Promise<boolean>;
	handleSelectMainWorktree: (workspaceId: string) => Promise<boolean>;
};

/**
 * Worktree-selection handlers. Two entry points:
 *
 * - `handleSelectWorktree` switches the selected worktree within a (possibly
 *   non-active) workspace, applying any pending session restore and emitting
 *   binding-change telemetry.
 * - `handleSelectSidebarWorktree` is the sidebar wrapper that first activates
 *   the target workspace if the user crossed a workspace boundary, then
 *   delegates to `handleSelectWorktree`.
 * - `handleSelectMainWorktree` does the same for a workspace's main worktree,
 *   which is only known once the workspace is loaded.
 */
export function useWorktreeSelection(options: Options): UseWorktreeSelection {
	const {
		activeWorkspaceId,
		worktrees,
		workspaceState,
		appWorkspacesRef,
		activeWorkspaceStateRef,
		prevActiveWorkspaceIdRef,
		pendingRestoreSessions,
		setPendingRestoreSessions,
		dispatch,
		activateWorkspace,
		recreatePersistedProcesses,
		agentResume,
	} = options;
	// An activation hands over its restores as they were when it began, and
	// one of them may have been opened by hand before it finished.
	const openedRestoresRef = useRef(new WeakSet<PersistedWorktreeSession>());

	const handleSelectWorktree = useCallback(
		async (worktreeId: string, targetContext?: TargetContext) => {
			const targetWorkspaceId = targetContext?.workspaceId ?? activeWorkspaceId;
			if (!targetWorkspaceId) return false;
			const targetWorktrees = targetContext?.worktrees ?? worktrees;
			const targetWorkspaceState =
				targetContext?.workspaceState ?? workspaceState;

			// Dirty inline editors must be resolved before unmounting them. The
			// gate drives the per-editor Save/Discard/Cancel dialog and short-
			// circuits the switch when the user cancels. Only await when an
			// editor is actually mounted — otherwise an unconditional await
			// would break React's synchronous event-handler batching and cause
			// dependent effects (poll-on-worktree-change) to fire an extra time.
			if (hasInlineEditorsRegistered()) {
				const gate = await runInlineEditorDirtyGate();
				if (gate === "cancel") return false;
			}

			void logRendererShellEvent({
				event: "worktree-select",
				windowId: null,
				reasonKind: "user_action",
				reason: "worktree_switch",
				data: {
					activeWorkspaceId: targetWorkspaceId,
					previousWorktreeId:
						activeWorkspaceStateRef.current.selectedWorktreeId,
					nextWorktreeId: worktreeId,
				},
			});
			void logBindingChange({
				reasonKind: "user_action",
				reason: "worktree_switch",
				isExpected: true,
				expectedBecause: "user_explicit_worktree_select",
				previousBinding: {
					workspaceId: targetWorkspaceId,
					worktreeId: activeWorkspaceStateRef.current.selectedWorktreeId,
				},
				nextBinding: { workspaceId: targetWorkspaceId, worktreeId },
			});

			// The pending map value is tagged with its owning workspace id, but the
			// fire path always dispatches through the GLOBAL `dispatch`, which routes
			// to the active workspace. A worktree of another workspace is only
			// reached through selectIn, which activates that workspace first and
			// gives up if another one has been selected by the time it is loaded, so
			// a pending session's owning workspace is the active one here.
			const saved = (targetContext?.pendingRestoreSessions ??
				pendingRestoreSessions)[worktreeId]?.session;
			const pending =
				saved && !openedRestoresRef.current.has(saved) ? saved : undefined;
			if (pending) {
				openedRestoresRef.current.add(pending);
				dispatch({
					type: "session/restoreSnapshot",
					workspaceId: targetWorkspaceId,
					snapshot: pending,
				});
				setPendingRestoreSessions((prev) => {
					const next = { ...prev };
					delete next[worktreeId];
					return next;
				});
			}

			dispatch({ type: "session/selectWorktree", worktreeId });
			if (pending?.activeProcessSessionId) {
				dispatch({
					type: "session/markProcessViewed",
					worktreeId,
					processId: pending.activeProcessSessionId,
				});
				dispatch({
					type: "session/clearProcessAgentAttention",
					worktreeId,
					processId: pending.activeProcessSessionId,
					sticky: false,
					clearedAt: Date.now(),
				});
			} else {
				// workspaceState is the pre-dispatch snapshot from this render's
				// closure; reading activeProcessSessionId from it is correct here
				// because the preceding session/selectWorktree dispatch is batched
				// by React and has not yet been applied to workspaceState. For
				// non-pending sessions the data we need already existed before the
				// dispatch, so the stale read is safe.
				const session = targetWorkspaceState.sessionsByWorktreeId[worktreeId];
				if (session?.activeProcessSessionId) {
					dispatch({
						type: "session/markProcessViewed",
						worktreeId,
						processId: session.activeProcessSessionId,
					});
					dispatch({
						type: "session/clearProcessAgentAttention",
						worktreeId,
						processId: session.activeProcessSessionId,
						sticky: false,
						clearedAt: Date.now(),
					});
				}
			}
			// clear session-level mcp attention if present — runs regardless of
			// whether there was a pending restore
			if (
				targetWorkspaceState.sessionsByWorktreeId[worktreeId]
					?.agentAttentionReasons?.mcp != null
			) {
				dispatch({
					type: "session/clearSessionAgentAttention",
					worktreeId,
				});
			}

			if (pending) {
				const worktree = targetWorktrees.find(
					(entry) => entry.id === worktreeId,
				);
				if (worktree) {
					await recreatePersistedProcesses(
						worktree,
						pending,
						targetWorkspaceId,
						agentResume,
					);
				}
			}
			return true;
		},
		[
			activeWorkspaceId,
			worktrees,
			workspaceState,
			activeWorkspaceStateRef,
			pendingRestoreSessions,
			setPendingRestoreSessions,
			dispatch,
			recreatePersistedProcesses,
			agentResume,
		],
	);

	const selectIn = useCallback(
		async (
			workspaceId: string,
			nextWorktreeId: string | null,
			pick: (worktrees: Worktree[]) => string | undefined,
		): Promise<boolean> => {
			// Checked before the gate: nobody should be asked to discard edits for
			// a workspace this window cannot switch to.
			if (!appWorkspacesRef.current.workspacesById[workspaceId]) return false;
			const isCrossWorkspace =
				workspaceId !== appWorkspacesRef.current.activeWorkspaceId;
			// Run the dirty gate BEFORE activateWorkspace so a dirty editor in
			// the outgoing workspace cannot be unmounted (and thus unregistered)
			// before the user has confirmed Save/Discard/Cancel. Same-workspace
			// switches still hit handleSelectWorktree's gate below; this is the
			// extra cross-workspace guard.
			if (isCrossWorkspace && hasInlineEditorsRegistered()) {
				const gate = await runInlineEditorDirtyGate();
				if (gate === "cancel") return false;
			}
			if (isCrossWorkspace) {
				void logRendererShellEvent({
					event: "workspace-select",
					windowId: null,
					reasonKind: "user_action",
					reason: "workspace_switch",
					data: {
						activeWorkspaceId: appWorkspacesRef.current.activeWorkspaceId,
						nextWorkspaceId: workspaceId,
					},
				});
				void logBindingChange({
					reasonKind: "user_action",
					reason: "workspace_switch",
					isExpected: true,
					expectedBecause: "user_explicit_workspace_select",
					previousBinding: {
						workspaceId: appWorkspacesRef.current.activeWorkspaceId,
						worktreeId: activeWorkspaceStateRef.current.selectedWorktreeId,
					},
					nextBinding: { workspaceId, worktreeId: nextWorktreeId },
				});
			}
			let targetContext: TargetContext | null;
			if (workspaceId === appWorkspacesRef.current.activeWorkspaceId) {
				targetContext = { workspaceId, worktrees, workspaceState };
			} else {
				targetContext = await activateWorkspace(workspaceId);
				// Loading can take long, and the operator may have moved on.
				if (targetContext?.workspaceId !== prevActiveWorkspaceIdRef.current) {
					return false;
				}
			}
			if (!targetContext) return false;
			const worktreeId = pick(targetContext.worktrees);
			if (!worktreeId) return false;
			return handleSelectWorktree(worktreeId, targetContext);
		},
		[
			appWorkspacesRef,
			activeWorkspaceStateRef,
			prevActiveWorkspaceIdRef,
			worktrees,
			workspaceState,
			activateWorkspace,
			handleSelectWorktree,
		],
	);

	const handleSelectSidebarWorktree = useCallback(
		(workspaceId: string, worktreeId: string) =>
			selectIn(workspaceId, worktreeId, () => worktreeId),
		[selectIn],
	);

	const handleSelectMainWorktree = useCallback(
		(workspaceId: string) => {
			const mainOf = (entries: Worktree[] | undefined) =>
				entries?.find((entry) => entry.isMain)?.id;
			const known = appWorkspacesRef.current.workspacesById[workspaceId];
			return selectIn(workspaceId, mainOf(known?.worktrees) ?? null, mainOf);
		},
		[appWorkspacesRef, selectIn],
	);

	return {
		handleSelectWorktree,
		handleSelectSidebarWorktree,
		handleSelectMainWorktree,
	};
}
