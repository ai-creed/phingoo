import { useCallback } from "react";
import type { Worktree } from "../../../shared/models/worktree";
import { logRendererShellEvent } from "../../features/terminals/logic/shell-event-logger";
import {
	hasInlineEditorsRegistered,
	runInlineEditorDirtyGate,
} from "../../features/viewer/inline-editor-registry";
import { logBindingChange } from "../logging/log-binding-change";
import type { UseActiveWorkspace } from "./use-active-workspace";
import type { UseWorkspaceLifecycle } from "./use-workspace-lifecycle";

type Options = Pick<
	UseActiveWorkspace,
	| "activeWorkspaceId"
	| "appWorkspacesRef"
	| "activeWorkspaceStateRef"
	| "getWorkspaceStateById"
	| "createScopedWorkspaceDispatch"
> &
	Pick<UseWorkspaceLifecycle, "activateWorkspace" | "openSavedSession">;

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
 * Worktree-selection handlers. Three entry points:
 *
 * - `handleSelectWorktree` switches the selected worktree within a (possibly
 *   non-active) workspace, applying any pending session restore and emitting
 *   binding-change telemetry.
 * - `handleSelectSidebarWorktree` is the sidebar wrapper that first activates
 *   the target workspace if the user crossed a workspace boundary, then
 *   selects the worktree in it.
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
		activateWorkspace,
		openSavedSession,
	} = options;

	/** For a caller that has settled what happens to unsaved edits. */
	const selectWorktree = useCallback(
		async (worktreeId: string, targetWorkspaceId: string) => {
			const dispatch = createScopedWorkspaceDispatch(targetWorkspaceId);
			const previousWorktreeId =
				getWorkspaceStateById(targetWorkspaceId)?.selectedWorktreeId ?? null;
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

			// The session is in the state from here on, its terminals follow.
			const reopened = openSavedSession(targetWorkspaceId, worktreeId);

			dispatch({ type: "session/selectWorktree", worktreeId });
			const session =
				getWorkspaceStateById(targetWorkspaceId)?.sessionsByWorktreeId[
					worktreeId
				];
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
			if (session?.agentAttentionReasons?.mcp != null) {
				dispatch({
					type: "session/clearSessionAgentAttention",
					worktreeId,
				});
			}

			await reopened;
			return true;
		},
		[getWorkspaceStateById, createScopedWorkspaceDispatch, openSavedSession],
	);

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
			return selectWorktree(worktreeId, targetWorkspaceId);
		},
		[activeWorkspaceId, selectWorktree],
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
			const isLoaded = !!getWorkspaceStateById(workspaceId);
			if (!isLoaded || isCrossWorkspace) {
				const activation = activateWorkspace(workspaceId);
				// A loaded one is selected at once. Waiting would show, and so open,
				// the session that was selected there before.
				if (!isLoaded) selectedId = await activation;
				// Loading can take long, and the operator may have moved on.
				if (selectedId !== appWorkspacesRef.current.activeWorkspaceId) {
					return false;
				}
			}
			const selected =
				selectedId && appWorkspacesRef.current.workspacesById[selectedId];
			const worktreeId = selected && pick(selected.worktrees);
			if (!worktreeId) return false;
			// Asked above, and nothing was waited for since. Waiting for a second
			// answer would show, and so open, the session selected there before.
			return isCrossWorkspace && isLoaded
				? selectWorktree(worktreeId, workspaceId)
				: handleSelectWorktree(worktreeId, selectedId);
		},
		[
			appWorkspacesRef,
			activeWorkspaceStateRef,
			getWorkspaceStateById,
			activateWorkspace,
			selectWorktree,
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
