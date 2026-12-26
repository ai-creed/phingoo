import { useCallback } from "react";
import { repository as repositoryClient } from "../../lib/desktop-client";
import {
	workspaceReducer,
	worktreeTerminalProcessIds,
	type WorkspaceState,
} from "../../features/workspace/logic/workspace-state";
import type { UseActiveWorkspace } from "./use-active-workspace";

type Options = Pick<
	UseActiveWorkspace,
	| "activeWorkspaceId"
	| "dispatchAppWorkspaces"
	| "dispatch"
	| "appWorkspacesRef"
	| "activeWorkspaceStateRef"
	| "inactiveWorkspaceStatesRef"
	| "prevActiveWorkspaceIdRef"
> & {
	stopSession: (sessionId: string) => Promise<void>;
	removeSession: (sessionId: string) => void;
};

export type RefreshWorktreeInventory = (options?: {
	preferredSelectedWorktreeId?: string | null;
	skipRuntimeCleanupWorktreeIds?: string[];
}) => Promise<void>;

/**
 * Reads the selected workspace's worktrees from disk and brings its state in
 * line: terminals of worktrees that are gone are stopped, new worktrees appear.
 *
 * The operator can select another workspace while it waits, so every step names
 * the workspace it began with and looks its state up anew.
 */
export function useWorktreeInventory(
	options: Options,
): RefreshWorktreeInventory {
	const {
		activeWorkspaceId: workspaceId,
		dispatchAppWorkspaces,
		dispatch,
		appWorkspacesRef,
		activeWorkspaceStateRef,
		inactiveWorkspaceStatesRef,
		prevActiveWorkspaceIdRef,
		stopSession,
		removeSession,
	} = options;

	return useCallback(
		async (refreshOptions) => {
			if (!workspaceId) return;
			const latest = await repositoryClient.listWorktrees(workspaceId);
			const latestIds = new Set(latest.map((worktree) => worktree.id));
			const skipCleanupIds = new Set(
				refreshOptions?.skipRuntimeCleanupWorktreeIds ?? [],
			);

			// `getWorkspaceStateById` goes by the last render, and right after a
			// switch would hand out the newly selected workspace's state.
			const isSelected = () => prevActiveWorkspaceIdRef.current === workspaceId;
			const registered = () =>
				appWorkspacesRef.current.workspacesById[workspaceId];
			const stateNow = () =>
				isSelected()
					? activeWorkspaceStateRef.current
					: (inactiveWorkspaceStatesRef.current.get(workspaceId) ??
						registered()?.workspaceState);

			const removedWorktreeIds = (registered()?.worktrees ?? [])
				.map((worktree) => worktree.id)
				.filter((id) => !latestIds.has(id) && !skipCleanupIds.has(id));
			for (const removedWorktreeId of removedWorktreeIds) {
				const removedSession =
					stateNow()?.sessionsByWorktreeId[removedWorktreeId];
				if (!removedSession) continue;
				for (const processId of worktreeTerminalProcessIds(removedSession)) {
					const process = stateNow()?.processSessionsById[processId];
					if (!process?.terminalSessionId) continue;
					try {
						await stopSession(process.terminalSessionId);
					} catch {
						// External worktree removal already invalidated the cwd; still
						// clear the renderer's runtime copy so stale terminals disappear.
					}
					removeSession(process.terminalSessionId);
				}
			}

			const reconcile = (state: WorkspaceState) =>
				workspaceReducer(state, {
					type: "workspace/reconcileWorktrees",
					worktrees: latest,
				});
			dispatchAppWorkspaces({
				type: "workspace/reconcileWorktrees",
				workspaceId,
				worktrees: latest,
			});
			// Later dispatches build on these, not on what has been rendered.
			const inactive = inactiveWorkspaceStatesRef.current.get(workspaceId);
			if (isSelected()) {
				activeWorkspaceStateRef.current = reconcile(
					activeWorkspaceStateRef.current,
				);
			} else if (inactive) {
				inactiveWorkspaceStatesRef.current.set(
					workspaceId,
					reconcile(inactive),
				);
			}

			const preferredId = refreshOptions?.preferredSelectedWorktreeId;
			if (preferredId && latestIds.has(preferredId) && isSelected()) {
				dispatch({ type: "session/selectWorktree", worktreeId: preferredId });
			}
		},
		[
			workspaceId,
			dispatchAppWorkspaces,
			dispatch,
			appWorkspacesRef,
			activeWorkspaceStateRef,
			inactiveWorkspaceStatesRef,
			prevActiveWorkspaceIdRef,
			stopSession,
			removeSession,
		],
	);
}
