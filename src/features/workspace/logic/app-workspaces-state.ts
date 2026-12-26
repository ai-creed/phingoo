import type { AppWorkspace } from "../../../../shared/models/app-workspace";
import type { Repository } from "../../../../shared/models/repository";
import type { Worktree } from "../../../../shared/models/worktree";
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
	  }
	| {
			/**
			 * Opened at another path. `movedIds` has the new id of each worktree that
			 * lies elsewhere now.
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
		const { worktrees } = action;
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
						}),
				},
			},
		};
	}

	if (action.type === "workspace/relocate") {
		const existing = state.workspacesById[action.workspaceId];
		if (!existing) return state;
		const { repository, worktrees, movedIds } = action;
		return {
			...state,
			workspacesById: {
				...state.workspacesById,
				[action.workspaceId]: {
					...existing,
					repository,
					// Any other change is for the next refresh, which also stops the
					// terminals of the worktrees that are gone. It finds them by these
					// entries, so each keeps the id of its session, listed or not.
					worktrees: existing.worktrees.map((was) => {
						const id = movedIds[was.id];
						if (!id) return was;
						const moved = worktrees.find((worktree) => worktree.id === id);
						return moved ?? { ...was, id, path: id };
					}),
					workspaceState:
						existing.workspaceState &&
						workspaceReducer(existing.workspaceState, {
							type: "workspace/moveWorktrees",
							movedIds,
						}),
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
