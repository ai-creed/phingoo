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
	handleSelectWorktree: (worktreeId: string) => Promise<boolean>;
	handleSelectSidebarWorktree: (
		workspaceId: string,
		worktreeId: string,
	) => Promise<boolean>;
	handleSelectMainWorktree: (workspaceId: string) => Promise<boolean>;
};

/**
 * Worktree-selection handlers. Three entry points:
 *
 * - `handleSelectWorktree` switches the selected worktree within the workspace
 *   on the screen, applying any pending session restore and emitting
 *   binding-change telemetry.
 * - `handleSelectSidebarWorktree` is the sidebar wrapper that also shows the
 *   workspace of the worktree, loading it first if need be.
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
			// That can take long, and the operator may have moved on.
			return (
				appWorkspacesRef.current.activeWorkspaceId === targetWorkspaceId &&
				getWorkspaceStateById(targetWorkspaceId)?.selectedWorktreeId ===
					worktreeId
			);
		},
		[
			appWorkspacesRef,
			getWorkspaceStateById,
			createScopedWorkspaceDispatch,
			openSavedSession,
		],
	);

	const handleSelectWorktree = useCallback(
		async (worktreeId: string) => {
			if (!activeWorkspaceId) return false;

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
			return selectWorktree(worktreeId, activeWorkspaceId);
		},
		[activeWorkspaceId, selectWorktree],
	);

	const selectIn = useCallback(
		async (
			workspaceId: string,
			pick: (worktrees: Worktree[]) => string | undefined,
		): Promise<boolean> => {
			let selection: Promise<boolean> | null = null;
			await activateWorkspace(workspaceId, (loadedId) => {
				const { activeWorkspaceId: previousId, workspacesById } =
					appWorkspacesRef.current;
				const worktreeId = pick(workspacesById[loadedId].worktrees);
				if (loadedId !== previousId) {
					void logRendererShellEvent({
						event: "workspace-select",
						windowId: null,
						reasonKind: "user_action",
						reason: "workspace_switch",
						data: {
							activeWorkspaceId: previousId,
							nextWorkspaceId: loadedId,
						},
					});
					void logBindingChange({
						reasonKind: "user_action",
						reason: "workspace_switch",
						isExpected: true,
						expectedBecause: "user_explicit_workspace_select",
						previousBinding: {
							workspaceId: previousId,
							worktreeId: activeWorkspaceStateRef.current.selectedWorktreeId,
						},
						nextBinding: {
							workspaceId: loadedId,
							worktreeId: worktreeId ?? null,
						},
					});
				}
				if (worktreeId) selection = selectWorktree(worktreeId, loadedId);
			});
			return selection ?? false;
		},
		[
			appWorkspacesRef,
			activeWorkspaceStateRef,
			activateWorkspace,
			selectWorktree,
		],
	);

	const handleSelectSidebarWorktree = useCallback(
		(workspaceId: string, worktreeId: string) =>
			selectIn(workspaceId, () => worktreeId),
		[selectIn],
	);

	const handleSelectMainWorktree = useCallback(
		(workspaceId: string) =>
			selectIn(
				workspaceId,
				(worktrees) => worktrees.find((entry) => entry.isMain)?.id,
			),
		[selectIn],
	);

	return {
		handleSelectWorktree,
		handleSelectSidebarWorktree,
		handleSelectMainWorktree,
	};
}
