import { useCallback, useMemo, useRef, useState } from "react";
import type { Dispatch, MutableRefObject } from "react";
import type { AppWorkspace } from "../../../shared/models/app-workspace";
import type { Repository } from "../../../shared/models/repository";
import type { Worktree } from "../../../shared/models/worktree";
import {
	appWorkspacesReducer,
	createAppWorkspacesState,
	type AppWorkspacesAction,
	type AppWorkspacesState,
} from "../../features/workspace/logic/app-workspaces-state";
import {
	createWorkspaceState,
	workspaceReducer,
	type WorkspaceAction,
	type WorkspaceState,
} from "../../features/workspace/logic/workspace-state";

export type UseActiveWorkspace = {
	// The registry as of this render + raw dispatch
	appWorkspaces: AppWorkspacesState;
	dispatchAppWorkspaces: Dispatch<AppWorkspacesAction>;

	// Derived view of the active workspace
	activeWorkspace: AppWorkspace | null;
	activeWorkspaceId: string | null;
	repository: Repository | null;
	worktrees: Worktree[];
	workspaceState: WorkspaceState;

	// Dispatch helpers
	dispatch: (action: WorkspaceAction) => void;
	createScopedWorkspaceDispatch: (
		workspaceId: string,
	) => (action: WorkspaceAction) => void;
	getWorkspaceStateById: (workspaceId: string) => WorkspaceState | null;

	/** The registry with every write so far, also those not rendered yet. */
	appWorkspacesRef: { readonly current: AppWorkspacesState };
	/** The selected workspace's state in it. */
	activeWorkspaceStateRef: { readonly current: WorkspaceState };

	// Refs to the last render
	worktreesRef: MutableRefObject<Worktree[]>;
	workspaceStateRef: MutableRefObject<WorkspaceState>;
};

/**
 * Owns the workspaces and their state. Every write goes to the registry in
 * `appWorkspacesRef` first and is rendered from there, so sequential writes add
 * up, whoever makes them and whichever workspace is selected by then.
 */
export function useActiveWorkspace(): UseActiveWorkspace {
	const [appWorkspaces, setAppWorkspaces] = useState(createAppWorkspacesState);
	// Never assigned from a render, which can lack the latest writes.
	const appWorkspacesRef = useRef(appWorkspaces);

	// Derive active workspace data
	const activeWorkspace = appWorkspaces.activeWorkspaceId
		? (appWorkspaces.workspacesById[appWorkspaces.activeWorkspaceId] ?? null)
		: null;
	const repository = activeWorkspace?.repository ?? null;
	const worktrees = activeWorkspace?.worktrees ?? [];
	const activeWorkspaceId = appWorkspaces.activeWorkspaceId;
	const workspaceState =
		activeWorkspace?.workspaceState ?? createWorkspaceState([]);

	const dispatchAppWorkspaces = useCallback((action: AppWorkspacesAction) => {
		appWorkspacesRef.current = appWorkspacesReducer(
			appWorkspacesRef.current,
			action,
		);
		setAppWorkspaces(appWorkspacesRef.current);
	}, []);

	const getWorkspaceStateById = useCallback(
		(workspaceId: string): WorkspaceState | null =>
			appWorkspacesRef.current.workspacesById[workspaceId]?.workspaceState ??
			null,
		[],
	);

	const createScopedWorkspaceDispatch = useCallback(
		(workspaceId: string) => (action: WorkspaceAction) => {
			const state = getWorkspaceStateById(workspaceId);
			if (!state) return;
			dispatchAppWorkspaces({
				type: "workspace/updateWorkspaceState",
				workspaceId,
				workspaceState: workspaceReducer(state, action),
			});
		},
		[getWorkspaceStateById, dispatchAppWorkspaces],
	);

	const dispatch = useCallback(
		(action: WorkspaceAction) => {
			const selected = appWorkspacesRef.current.activeWorkspaceId;
			if (selected) createScopedWorkspaceDispatch(selected)(action);
		},
		[createScopedWorkspaceDispatch],
	);

	const activeWorkspaceStateRef = useMemo(
		() => ({
			get current() {
				const selected = appWorkspacesRef.current.activeWorkspaceId;
				return (
					(selected && getWorkspaceStateById(selected)) ||
					createWorkspaceState([])
				);
			},
		}),
		[getWorkspaceStateById],
	);

	const worktreesRef = useRef(worktrees);
	worktreesRef.current = worktrees;
	const workspaceStateRef = useRef(workspaceState);
	workspaceStateRef.current = workspaceState;

	return {
		appWorkspaces,
		dispatchAppWorkspaces,
		activeWorkspace,
		activeWorkspaceId,
		repository,
		worktrees,
		workspaceState,
		dispatch,
		createScopedWorkspaceDispatch,
		getWorkspaceStateById,
		appWorkspacesRef,
		activeWorkspaceStateRef,
		worktreesRef,
		workspaceStateRef,
	};
}
