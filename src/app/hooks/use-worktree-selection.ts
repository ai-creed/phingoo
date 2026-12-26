import { useCallback } from "react";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import type { PersistedWorktreeSession } from "../../../shared/models/persisted-workspace-state";
import type { Worktree } from "../../../shared/models/worktree";
import type { PendingRestoreEntry } from "../../features/workspace/logic/workspace-persistence";
import { logRendererShellEvent } from "../../features/terminals/logic/shell-event-logger";
import {
	hasInlineEditorsRegistered,
	runInlineEditorDirtyGate,
} from "../../features/viewer/inline-editor-registry";
import { logBindingChange } from "../logging/log-binding-change";
import type { AgentResumeMode } from "../../../shared/models/persisted-settings";
import type { UseActiveWorkspace } from "./use-active-workspace";

type Options = Pick<
	UseActiveWorkspace,
	| "activeWorkspaceId"
	| "appWorkspacesRef"
	| "activeWorkspaceStateRef"
	| "getWorkspaceStateById"
	| "createScopedWorkspaceDispatch"
> & {
	/** The sessions still to be restored, ahead of the render after a load. */
	pendingRestoreSessionsRef: MutableRefObject<
		Record<string, PendingRestoreEntry>
	>;
	setPendingRestoreSessions: Dispatch<
		SetStateAction<Record<string, PendingRestoreEntry>>
	>;
	activateWorkspace: (workspaceId: string) => Promise<string | null>;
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
		targetWorkspaceId?: string | null,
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
		appWorkspacesRef,
		activeWorkspaceStateRef,
		getWorkspaceStateById,
		createScopedWorkspaceDispatch,
		pendingRestoreSessionsRef,
		setPendingRestoreSessions,
		activateWorkspace,
		recreatePersistedProcesses,
		agentResume,
	} = options;

	const handleSelectWorktree = useCallback(
		async (worktreeId: string, targetWorkspaceId = activeWorkspaceId) => {
			if (!targetWorkspaceId) return false;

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

			const dispatch = createScopedWorkspaceDispatch(targetWorkspaceId);
			const before = getWorkspaceStateById(targetWorkspaceId);
			const previousWorktreeId = before?.selectedWorktreeId ?? null;
			void logRendererShellEvent({
				event: "worktree-select",
				windowId: null,
				reasonKind: "user_action",
				reason: "worktree_switch",
				data: {
					activeWorkspaceId: targetWorkspaceId,
					previousWorktreeId,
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
					worktreeId: previousWorktreeId,
				},
				nextBinding: { workspaceId: targetWorkspaceId, worktreeId },
			});

			const pending = pendingRestoreSessionsRef.current[worktreeId]?.session;
			if (pending) {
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
				const session = before?.sessionsByWorktreeId[worktreeId];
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
				before?.sessionsByWorktreeId[worktreeId]?.agentAttentionReasons?.mcp !=
				null
			) {
				dispatch({
					type: "session/clearSessionAgentAttention",
					worktreeId,
				});
			}

			if (pending) {
				const worktree = appWorkspacesRef.current.workspacesById[
					targetWorkspaceId
				]?.worktrees.find((entry) => entry.id === worktreeId);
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
			appWorkspacesRef,
			getWorkspaceStateById,
			createScopedWorkspaceDispatch,
			pendingRestoreSessionsRef,
			setPendingRestoreSessions,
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
			let selectedId: string | null = workspaceId;
			if (
				workspaceId !== appWorkspacesRef.current.activeWorkspaceId ||
				!getWorkspaceStateById(workspaceId)
			) {
				selectedId = await activateWorkspace(workspaceId);
				// Loading can take long, and the operator may have moved on.
				if (selectedId !== appWorkspacesRef.current.activeWorkspaceId) {
					return false;
				}
			}
			const selected =
				selectedId && appWorkspacesRef.current.workspacesById[selectedId];
			const worktreeId = selected && pick(selected.worktrees);
			if (!worktreeId) return false;
			return handleSelectWorktree(worktreeId, selectedId);
		},
		[
			appWorkspacesRef,
			activeWorkspaceStateRef,
			getWorkspaceStateById,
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
