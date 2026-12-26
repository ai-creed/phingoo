import type { AppWorkspace } from "../../../shared/models/app-workspace";
import {
	WorkspaceSnapshotSchema,
	type PersistedSavedWorkspace,
} from "../../../shared/models/persisted-workspace-state";
import type { Repository } from "../../../shared/models/repository";
import type { Worktree } from "../../../shared/models/worktree";
import {
	buildSavedWorkspace,
	mergePendingIntoSaved,
	type PendingRestoreEntry,
} from "../../../src/features/workspace/logic/workspace-persistence";
import { createWorkspaceState } from "../../../src/features/workspace/logic/workspace-state";

export const repo = (rootPath: string): Repository => ({
	id: rootPath,
	name: rootPath.split("/").filter(Boolean).at(-1) ?? rootPath,
	rootPath,
	repoId: null,
});

export const worktree = (id: string, isMain: boolean): Worktree => ({
	id,
	repositoryId: "repo",
	branchName: isMain ? "main" : id,
	path: id,
	label: id,
	isMain,
});

export function savedWorkspace(
	workspaceId: string,
	rootPath: string,
	worktreeIds: string[],
	selectedWorktreeId: string | null,
): PersistedSavedWorkspace {
	const snapshot = WorkspaceSnapshotSchema.parse({
		repositoryPath: rootPath,
		repoId: null,
		selectedWorktreeId,
		commandPresets: [],
		worktreeSessions: worktreeIds.map((worktreeId) => ({
			worktreeId,
			note: "",
			reviewMode: "files",
			viewerMode: "file",
			selectedFilePath: null,
			selectedChangedFilePath: null,
			activeProcessSessionId: null,
			nextAdHocNumber: 1,
			processSessions: [],
		})),
	});
	return { workspaceId, repositoryPath: rootPath, repoId: null, snapshot };
}

/** Each saved session has a note and one terminal. */
export function savedWithTerminals(
	...args: Parameters<typeof savedWorkspace>
): PersistedSavedWorkspace {
	const saved = savedWorkspace(...args);
	for (const session of saved.snapshot.worktreeSessions) {
		session.note = `saved ${session.worktreeId}`;
		session.processSessions = [
			{
				id: `p:${session.worktreeId}`,
				origin: "adHoc",
				presetId: null,
				label: "zsh",
				command: null,
				pinned: false,
				terminalSessionId: null,
				resumeCommand: null,
			},
		];
	}
	return saved;
}

/** Listed in the sidebar, not loaded. */
export const dormantWorkspace = (
	saved: PersistedSavedWorkspace,
): AppWorkspace => ({
	workspaceId: saved.workspaceId,
	repository: repo(saved.repositoryPath),
	worktrees: [],
	workspaceState: null,
	persistedSnapshot: saved,
	hydrationState: "dormant",
	loadError: null,
});

export const loadedWorkspace = (
	workspaceId: string,
	worktrees: Worktree[],
): AppWorkspace => ({
	workspaceId,
	repository: repo(worktrees[0].path),
	worktrees,
	workspaceState: createWorkspaceState(worktrees),
	persistedSnapshot: null,
	hydrationState: "active",
	loadError: null,
});

/** What the next save writes as the note of a worktree. */
export function nextSavedNote(
	{ workspaceId, repository, workspaceState }: AppWorkspace,
	pending: Record<string, PendingRestoreEntry>,
	worktreeId: string,
): string | undefined {
	const { rootPath, repoId } = repository;
	return mergePendingIntoSaved(
		buildSavedWorkspace(workspaceId, rootPath, repoId, workspaceState!),
		Object.values(pending)
			.filter((entry) => entry.workspaceId === workspaceId)
			.map((entry) => entry.session),
	).snapshot.worktreeSessions.find(
		(session) => session.worktreeId === worktreeId,
	)?.note;
}
