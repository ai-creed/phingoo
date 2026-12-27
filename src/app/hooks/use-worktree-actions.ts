import { useCallback } from "react";
import type {
	CreateWorktreePreview,
	RemoveWorktreePreview,
} from "../../../shared/models/worktree-lifecycle";
import {
	discardPanes,
	discardTerminal,
} from "../../features/terminals/logic/discard-terminal";
import { terminalsWithoutPane } from "../../features/workspace/logic/terminal-places";
import { worktreeTerminalProcessIds } from "../../features/workspace/logic/workspace-state";
import {
	repository as repositoryClient,
	terminals,
} from "../../lib/desktop-client";
import { watchJumps } from "../../lib/last-jump";
import type { UseActiveWorkspace } from "./use-active-workspace";
import type { RefreshWorktreeInventory } from "./use-worktree-inventory";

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
	refreshWorktreeInventory: RefreshWorktreeInventory;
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
			const state = getWorkspaceStateById(workspaceId);
			const session = state?.sessionsByWorktreeId[worktreeId];
			if (!state || !session) return;
			const dispatch = createScopedWorkspaceDispatch(workspaceId);
			const processIds = worktreeTerminalProcessIds(session);
			for (const processId of processIds) {
				dispatch(
					session.floatingShellIds.includes(processId)
						? { type: "session/closeFloatingShell", worktreeId, processId }
						: { type: "session/closeProcess", worktreeId, processId },
				);
			}
			// Git can still refuse the removal, so a session that is not opened yet
			// keeps the terminals it names; the refresh after a removal stops them.
			await discardPanes(
				{ stopSession, removeSession },
				processIds.flatMap((id) => state.processSessionsById[id] ?? []),
			);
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
		const hasJumped = watchJumps();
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
				hasJumped,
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
		const { worktreeId } = removePreview;
		const endTerminalsWithoutPane = async () => {
			const listed = await terminals.list(workspaceId).catch(() => null);
			const workspaceState = getWorkspaceStateById(workspaceId);
			await Promise.all(
				terminalsWithoutPane({ workspaceState }, listed)
					.filter((terminal) => terminal.worktreeId === worktreeId)
					.map(({ id }) => discardTerminal({ stopSession, removeSession }, id)),
			);
		};
		setRemoveBusy(true);
		try {
			await closeProcessesForWorktree(worktreeId);
			await repositoryClient.removeWorktree(workspaceId, worktreeId);
			await endTerminalsWithoutPane();
			await refreshWorktreeInventory();
			setRemoveDialogOpen(false);
			setRemoveTargetId(null);
			setRemovePreview(null);
		} catch (err) {
			setRemoveError(err instanceof Error ? err.message : String(err));
			await refreshWorktreeInventory();
			// The branch is deleted last, so this can fail with the folder gone.
			const state = getWorkspaceStateById(workspaceId);
			if (state && !state.sessionsByWorktreeId[worktreeId]) {
				await endTerminalsWithoutPane();
			}
		} finally {
			setRemoveBusy(false);
		}
	}, [
		removePreview,
		workspaceId,
		getWorkspaceStateById,
		stopSession,
		removeSession,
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
