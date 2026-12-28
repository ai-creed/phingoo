import { expect } from "vitest";
import type { AppWorkspacesState } from "../../../src/features/workspace/logic/app-workspaces-state";
import { buildSavedWorkspace } from "../../../src/features/workspace/logic/workspace-persistence";

/**
 * What the operator has in a window: the workspace on the screen, and what is
 * selected, opened and saved in each. Loading a workspace does not change it.
 */
export const pictureOf = ({
	activeWorkspaceId,
	workspacesById,
}: AppWorkspacesState) => ({
	activeWorkspaceId,
	workspaces: Object.values(workspacesById).map(
		({ workspaceId, repository, workspaceState, persistedSnapshot }) => {
			const { rootPath, repoId } = repository;
			const saved = workspaceState
				? buildSavedWorkspace(workspaceId, rootPath, repoId, workspaceState)
				: persistedSnapshot;
			const sessions = saved?.snapshot.worktreeSessions;
			const unopened = workspaceState?.pendingRestoreSessions ?? sessions;
			return {
				workspaceId,
				selected: saved?.snapshot.selectedWorktreeId,
				unopened: unopened?.map(({ worktreeId }) => worktreeId),
				sessions,
			};
		},
	),
});

/** For a jump that is not carried out. */
export async function changesNothing(
	app: { picture: () => ReturnType<typeof pictureOf> },
	jump: () => Promise<unknown>,
): Promise<void> {
	const before = app.picture();
	await jump();
	expect(app.picture()).toEqual(before);
}
