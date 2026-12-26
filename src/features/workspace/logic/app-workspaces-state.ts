import type { AppWorkspace } from "../../../../shared/models/app-workspace";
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
	  };

export function createAppWorkspacesState(): AppWorkspacesState {
	return {
		activeWorkspaceId: null,
		workspaceOrder: [],
		workspacesById: {},
	};
}

/**
 * Whether the sessions of a workspace, in use or saved, belong to the folder
 * these worktrees were listed for. The path of a repository does not tell: it is
 * spelled as the operator typed it.
 */
export function hasSessionsIn(
	{ workspaceState, persistedSnapshot }: AppWorkspace,
	worktrees: Worktree[],
): boolean {
	const mainId = worktrees.find((worktree) => worktree.isMain)?.id;
	const sessions = workspaceState
		? Object.values(workspaceState.sessionsByWorktreeId)
		: (persistedSnapshot?.snapshot.worktreeSessions ?? []);
	return sessions.some((session) => session.worktreeId === mainId);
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
