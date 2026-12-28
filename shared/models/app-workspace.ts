import type { Repository } from "./repository";
import type { Worktree } from "./worktree";
import type { WorkspaceState } from "./workspace-state";
import type { PersistedSavedWorkspace } from "./persisted-workspace-state";

export type WorkspaceHydrationState = "dormant" | "active" | "inactiveLive";

export type AppWorkspace = {
	workspaceId: string;
	repository: Repository;
	/**
	 * The folder that was opened before that of `repository`, while the sessions
	 * have not followed from there yet: their worktree ids, which are paths, are
	 * still the old ones.
	 */
	sessionsRoot?: string;
	worktrees: Worktree[];
	workspaceState: WorkspaceState | null;
	persistedSnapshot: PersistedSavedWorkspace | null;
	hydrationState: WorkspaceHydrationState;
	loadError: string | null;
};
