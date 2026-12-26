import { useCallback } from "react";
import { repository as repositoryClient } from "../../lib/desktop-client";
import { claimPane } from "../../features/terminals/logic/pane-claims";
import { worktreeTerminalProcessIds } from "../../features/workspace/logic/workspace-state";
import type { Worktree } from "../../../shared/models/worktree";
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
	Pick<UseWorkspaceLifecycle, "addsRef"> & {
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
		getWorkspaceStateById,
		addsRef,
		stopSession,
		removeSession,
	} = options;

	return useCallback(
		async (refreshOptions) => {
			if (!workspaceId) return;
			const skipCleanupIds = new Set(
				refreshOptions?.skipRuntimeCleanupWorktreeIds ?? [],
			);

			const stopRemoved = async (latest: Worktree[]) => {
				const registered = appWorkspacesRef.current.workspacesById[workspaceId];
				const removedWorktreeIds = (registered?.worktrees ?? [])
					.map((worktree) => worktree.id)
					.filter(
						(id) =>
							!latest.some((worktree) => worktree.id === id) &&
							!skipCleanupIds.has(id),
					);
				for (const removedWorktreeId of removedWorktreeIds) {
					const removedSession =
						getWorkspaceStateById(workspaceId)?.sessionsByWorktreeId[
							removedWorktreeId
						];
					if (!removedSession) continue;
					for (const processId of worktreeTerminalProcessIds(removedSession)) {
						claimPane(processId);
						const process =
							getWorkspaceStateById(workspaceId)?.processSessionsById[
								processId
							];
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
			};

			let latest: Worktree[];
			let adds: Promise<unknown>;
			do {
				adds = addsRef.current;
				await adds;
				latest = await repositoryClient.listWorktrees(workspaceId);
				if (adds === addsRef.current) await stopRemoved(latest);
				// An add since then may have taken the workspace to another path.
			} while (adds !== addsRef.current);

			dispatchAppWorkspaces({
				type: "workspace/reconcileWorktrees",
				workspaceId,
				worktrees: latest,
			});

			const preferredId = refreshOptions?.preferredSelectedWorktreeId;
			if (
				preferredId &&
				latest.some(({ id }) => id === preferredId) &&
				appWorkspacesRef.current.activeWorkspaceId === workspaceId
			) {
				dispatch({ type: "session/selectWorktree", worktreeId: preferredId });
			}
		},
		[
			workspaceId,
			dispatchAppWorkspaces,
			dispatch,
			appWorkspacesRef,
			getWorkspaceStateById,
			addsRef,
			stopSession,
			removeSession,
		],
	);
}
