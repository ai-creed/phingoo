import { useCallback } from "react";
import { discardPanes } from "../../features/terminals/logic/discard-terminal";
import { panesIn } from "../../features/workspace/logic/terminal-places";
import type { UseActiveWorkspace } from "./use-active-workspace";
import type { UseWorkspaceLifecycle } from "./use-workspace-lifecycle";

type Options = Pick<
	UseActiveWorkspace,
	| "activeWorkspaceId"
	| "dispatchAppWorkspaces"
	| "dispatch"
	| "appWorkspacesRef"
	| "getWorkspaceStateById"
> &
	Pick<UseWorkspaceLifecycle, "readWorktrees"> & {
		stopSession: (sessionId: string) => Promise<void>;
		removeSession: (sessionId: string) => void;
	};

export type RefreshWorktreeInventory = (options?: {
	preferredSelectedWorktreeId?: string | null;
	/** Asked as it would be selected: a jump that came later has the last word. */
	hasJumped?: () => boolean;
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
		getWorkspaceStateById,
		readWorktrees,
		stopSession,
		removeSession,
	} = options;

	return useCallback(
		async (refreshOptions) => {
			if (!workspaceId) return;
			const { worktrees: latest, namedIds } = await readWorktrees(workspaceId);
			const was = getWorkspaceStateById(workspaceId);
			// Nothing is waited for before this: an add may take the workspace to
			// another path meanwhile, and `latest` would not be its worktrees.
			dispatchAppWorkspaces({
				type: "workspace/reconcileWorktrees",
				workspaceId,
				worktrees: latest,
				namedIds,
			});
			const kept = panesIn({
				workspaceState: getWorkspaceStateById(workspaceId),
			});

			const preferredId = refreshOptions?.preferredSelectedWorktreeId;
			if (
				preferredId &&
				latest.some(({ id }) => id === preferredId) &&
				!refreshOptions?.hasJumped?.() &&
				appWorkspacesRef.current.activeWorkspaceId === workspaceId
			) {
				dispatch({ type: "session/selectWorktree", worktreeId: preferredId });
			}

			await discardPanes(
				{ stopSession, removeSession },
				panesIn({ workspaceState: was }).filter(
					({ id }) => !kept.some((pane) => pane.id === id),
				),
			);
		},
		[
			workspaceId,
			dispatchAppWorkspaces,
			dispatch,
			appWorkspacesRef,
			getWorkspaceStateById,
			readWorktrees,
			stopSession,
			removeSession,
		],
	);
}
