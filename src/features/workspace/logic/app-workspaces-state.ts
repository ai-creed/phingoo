import type { AppWorkspace } from "../../../../shared/models/app-workspace";
import type { Repository } from "../../../../shared/models/repository";
import type { Worktree } from "../../../../shared/models/worktree";
import { folderOf, relocateState } from "./workspace-persistence";
import { workspaceReducer, type WorkspaceState } from "./workspace-state";

export type AppWorkspacesState = {
	activeWorkspaceId: string | null;
	workspaceOrder: string[];
	workspacesById: Record<string, AppWorkspace>;
};

export type AppWorkspacesAction =
	| { type: "workspace/register"; workspace: AppWorkspace }
	| { type: "workspace/select"; workspaceId: string }
	| { type: "workspace/remove"; workspaceId: string }
	| {
			type: "workspace/updateWorkspaceState";
			workspaceId: string;
			workspaceState: WorkspaceState;
	  }
	| {
			type: "workspace/reconcileWorktrees";
			workspaceId: string;
			worktrees: Worktree[];
			namedIds?: string[];
	  }
	| {
			/** Opened at another path, and the sessions have yet to follow. */
			type: "workspace/setRoot";
			workspaceId: string;
			repository: Repository;
	  }
	| {
			/**
			 * The sessions follow to where the workspace is opened. `movedIds` has the
			 * new id of each worktree that lies elsewhere now.
			 */
			type: "workspace/relocate";
			workspaceId: string;
			repository: Repository;
			worktrees: Worktree[];
			movedIds: Record<string, string>;
	  };

export function createAppWorkspacesState(): AppWorkspacesState {
	return {
		activeWorkspaceId: null,
		workspaceOrder: [],
		workspacesById: {},
	};
}

export function appWorkspacesReducer(
	state: AppWorkspacesState,
	action: AppWorkspacesAction,
): AppWorkspacesState {
	if (action.type === "workspace/register") {
		const exists = state.workspacesById[action.workspace.workspaceId];
		return {
			activeWorkspaceId:
				state.activeWorkspaceId ?? action.workspace.workspaceId,
			workspaceOrder: exists
				? state.workspaceOrder
				: [...state.workspaceOrder, action.workspace.workspaceId],
			workspacesById: {
				...state.workspacesById,
				[action.workspace.workspaceId]: action.workspace,
			},
		};
	}

	if (action.type === "workspace/select") {
		if (!state.workspacesById[action.workspaceId]) return state;
		const workspacesById = Object.fromEntries(
			Object.entries(state.workspacesById).map(([id, workspace]) => [
				id,
				{
					...workspace,
					hydrationState:
						id === action.workspaceId
							? ("active" as const)
							: workspace.workspaceState
								? ("inactiveLive" as const)
								: ("dormant" as const),
				},
			]),
		);
		return { ...state, activeWorkspaceId: action.workspaceId, workspacesById };
	}

	if (action.type === "workspace/updateWorkspaceState") {
		const existing = state.workspacesById[action.workspaceId];
		if (!existing) return state;
		return {
			...state,
			workspacesById: {
				...state.workspacesById,
				[action.workspaceId]: {
					...existing,
					workspaceState: action.workspaceState,
				},
			},
		};
	}

	if (action.type === "workspace/reconcileWorktrees") {
		const existing = state.workspacesById[action.workspaceId];
		if (!existing) return state;
		const { worktrees, namedIds } = action;
		return {
			...state,
			workspacesById: {
				...state.workspacesById,
				[action.workspaceId]: {
					...existing,
					worktrees,
					workspaceState:
						existing.workspaceState &&
						workspaceReducer(existing.workspaceState, {
							type: "workspace/reconcileWorktrees",
							worktrees,
							namedIds,
						}),
				},
			},
		};
	}

	if (action.type === "workspace/setRoot") {
		const existing = state.workspacesById[action.workspaceId];
		if (!existing) return state;
		const { repository } = action;
		const { rootPath: repositoryPath } = repository;
		const saved = existing.persistedSnapshot;
		return {
			...state,
			workspacesById: {
				...state.workspacesById,
				[action.workspaceId]: {
					...existing,
					repository,
					sessionsRoot: existing.sessionsRoot ?? folderOf(existing.repository),
					// What is saved of a workspace that is not loaded.
					persistedSnapshot: saved && {
						...saved,
						repositoryPath,
						snapshot: { ...saved.snapshot, repositoryPath },
					},
				},
			},
		};
	}

	if (action.type === "workspace/relocate") {
		const existing = state.workspacesById[action.workspaceId];
		if (!existing) return state;
		const { repository, movedIds } = action;
		// Any other change is for the next refresh, which also stops the terminals
		// of the worktrees that are gone.
		const worktrees = existing.worktrees.flatMap((was) => {
			const movedId = movedIds[was.id];
			if (!movedId) return was;
			return action.worktrees.find(({ id }) => id === movedId) ?? [];
		});
		return {
			...state,
			workspacesById: {
				...state.workspacesById,
				[action.workspaceId]: {
					...existing,
					repository,
					sessionsRoot: undefined,
					worktrees,
					workspaceState:
						existing.workspaceState &&
						relocateState(existing.workspaceState, movedIds, worktrees),
				},
			},
		};
	}

	if (action.type === "workspace/remove") {
		const { [action.workspaceId]: _removed, ...rest } = state.workspacesById;
		const workspaceOrder = state.workspaceOrder.filter(
			(id) => id !== action.workspaceId,
		);
		return {
			activeWorkspaceId:
				state.activeWorkspaceId === action.workspaceId
					? (workspaceOrder[0] ?? null)
					: state.activeWorkspaceId,
			workspaceOrder,
			workspacesById: rest,
		};
	}

	return state;
}
