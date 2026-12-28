import type { CommandPreset } from "./command-preset";
import type { PersistedWorktreeSession } from "./persisted-workspace-state";
import type { ProcessSession } from "./process-session";
import type { WorktreeSession } from "./worktree-session";

export type WorkspaceState = {
	selectedWorktreeId: string | null;
	commandPresets: CommandPreset[];
	processSessionsById: Record<string, ProcessSession>;
	sessionsByWorktreeId: Record<string, WorktreeSession>;
	nextAdHocNumberByWorktreeId: Record<string, number>;
	/**
	 * Saved sessions that are not opened yet, also those of worktrees that were
	 * missing when the workspace was loaded. They are saved again as they are.
	 */
	pendingRestoreSessions: PersistedWorktreeSession[];
	/**
	 * Those of them whose folder has gone away since, while git still names the
	 * worktree. They end when it no longer does.
	 */
	awayWorktreeIds: string[];
};
