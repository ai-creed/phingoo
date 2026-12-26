import { useCallback } from "react";
import type {
	CreateWorktreePreview,
	RemoveWorktreePreview,
} from "../../../shared/models/worktree-lifecycle";
import { claimPane } from "../../features/terminals/logic/pane-claims";
import { repository as repositoryClient } from "../../lib/desktop-client";
import { worktreeTerminalProcessIds } from "../../features/workspace/logic/workspace-state";
import type { UseActiveWorkspace } from "./use-active-workspace";

type Options = Pick<
	UseActiveWorkspace,
	"getWorkspaceStateById" | "createScopedWorkspaceDispatch"
> & {
	workspaceId: string | null;

	// Create-worktree state + setters
	createPreview: CreateWorktreePreview | null;
	createName: string;
	createBaseBranch: string | null;
	createSessionTitle: string;
	setCreateBusy: (busy: boolean) => void;
	setCreateDialogOpen: (open: boolean) => void;
	setCreateName: (next: string) => void;
	setCreateSessionTitle: (next: string) => void;
	setCreatePreview: (next: CreateWorktreePreview | null) => void;
	setCreateError: (next: string | null) => void;

	// Remove-worktree state + setters
	removePreview: RemoveWorktreePreview | null;
	setRemoveBusy: (busy: boolean) => void;
	setRemoveDialogOpen: (open: boolean) => void;
	setRemoveTargetId: (id: string | null) => void;
	setRemovePreview: (next: RemoveWorktreePreview | null) => void;
	setRemoveError: (next: string | null) => void;

	// Dependencies on other action surfaces
	stopSession: (sessionId: string) => Promise<void>;
	removeSession: (sessionId: string) => void;
	forgetDefaultShellEnsuredForWorktree: (worktreeId: string) => void;
	refreshWorktreeInventory: (options?: {
		preferredSelectedWorktreeId?: string | null;
		skipRuntimeCleanupWorktreeIds?: string[];
	}) => Promise<void>;
};

export type UseWorktreeActions = {
	handleConfirmCreateWorktree: () => Promise<void>;
	handleConfirmRemoveWorktree: () => Promise<void>;
	closeProcessesForWorktree: (worktreeId: string) => Promise<void>;
};

/**
 * Bundle of worktree-lifecycle handlers (create + remove + child-process
 * cleanup). Drives both dialogs end-to-end including state reset on success.
 *
 * The operator can select another workspace meanwhile, so every step names the
 * workspace it began with.
 */
export function useWorktreeActions(options: Options): UseWorktreeActions {
	const {
		workspaceId,
		getWorkspaceStateById,
		createScopedWorkspaceDispatch,
		createPreview,
		createName,
		createBaseBranch,
		createSessionTitle,
		setCreateBusy,
		setCreateDialogOpen,
		setCreateName,
		setCreateSessionTitle,
		setCreatePreview,
		setCreateError,
		removePreview,
		setRemoveBusy,
		setRemoveDialogOpen,
		setRemoveTargetId,
		setRemovePreview,
		setRemoveError,
		stopSession,
		removeSession,
		forgetDefaultShellEnsuredForWorktree,
		refreshWorktreeInventory,
	} = options;

	const closeProcessesForWorktree = useCallback(
		async (worktreeId: string) => {
			if (!workspaceId) return;
			const session =
				getWorkspaceStateById(workspaceId)?.sessionsByWorktreeId[worktreeId];
			if (!session) return;
			const dispatch = createScopedWorkspaceDispatch(workspaceId);
			for (const processId of worktreeTerminalProcessIds(session)) {
				claimPane(processId);
				const process =
					getWorkspaceStateById(workspaceId)?.processSessionsById[processId];
				if (process?.terminalSessionId) {
					try {
						await stopSession(process.terminalSessionId);
					} catch {
						// Removal is already confirmed; continue clearing renderer state.
					}
					removeSession(process.terminalSessionId);
				}
				dispatch(
					session.floatingShellIds.includes(processId)
						? { type: "session/closeFloatingShell", worktreeId, processId }
						: { type: "session/closeProcess", worktreeId, processId },
				);
			}
			// Clear the guard so a future worktree reusing the same id (same path)
			// gets a fresh default shell instead of being skipped because the id
			// is still in the Set from the removed worktree's first visit.
			forgetDefaultShellEnsuredForWorktree(worktreeId);
		},
		[
			workspaceId,
			getWorkspaceStateById,
			createScopedWorkspaceDispatch,
			stopSession,
			removeSession,
			forgetDefaultShellEnsuredForWorktree,
		],
	);

	const handleConfirmCreateWorktree = useCallback(async () => {
		if (!createPreview || !workspaceId) return;
		setCreateBusy(true);
		try {
			const created = await repositoryClient.createWorktree(
				workspaceId,
				createName,
				createBaseBranch ?? undefined,
			);
			// Reconcile first so the session for `created.id` exists; setting the
			// title before this no-ops (updateSession ignores missing sessions) and
			// silently drops the user's typed title.
			await refreshWorktreeInventory({
				preferredSelectedWorktreeId: created.id,
			});
			if (createSessionTitle.trim()) {
				createScopedWorkspaceDispatch(workspaceId)({
					type: "session/setTitle",
					worktreeId: created.id,
					title: createSessionTitle,
				});
			}
			setCreateDialogOpen(false);
			setCreateName("");
			setCreateSessionTitle("");
			setCreatePreview(null);
		} catch (err) {
			setCreateError(err instanceof Error ? err.message : String(err));
			await refreshWorktreeInventory();
		} finally {
			setCreateBusy(false);
		}
	}, [
		createPreview,
		workspaceId,
		createName,
		createBaseBranch,
		createSessionTitle,
		createScopedWorkspaceDispatch,
		refreshWorktreeInventory,
		setCreateBusy,
		setCreateDialogOpen,
		setCreateName,
		setCreateSessionTitle,
		setCreatePreview,
		setCreateError,
	]);

	const handleConfirmRemoveWorktree = useCallback(async () => {
		if (!removePreview || !workspaceId) return;
		setRemoveBusy(true);
		try {
			await closeProcessesForWorktree(removePreview.worktreeId);
			await repositoryClient.removeWorktree(
				workspaceId,
				removePreview.worktreeId,
			);
			await refreshWorktreeInventory({
				skipRuntimeCleanupWorktreeIds: [removePreview.worktreeId],
			});
			setRemoveDialogOpen(false);
			setRemoveTargetId(null);
			setRemovePreview(null);
		} catch (err) {
			setRemoveError(err instanceof Error ? err.message : String(err));
			await refreshWorktreeInventory();
		} finally {
			setRemoveBusy(false);
		}
	}, [
		removePreview,
		workspaceId,
		closeProcessesForWorktree,
		refreshWorktreeInventory,
		setRemoveBusy,
		setRemoveDialogOpen,
		setRemoveTargetId,
		setRemovePreview,
		setRemoveError,
	]);

	return {
		handleConfirmCreateWorktree,
		handleConfirmRemoveWorktree,
		closeProcessesForWorktree,
	};
}
