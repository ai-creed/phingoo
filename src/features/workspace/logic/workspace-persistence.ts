import type { Worktree } from "../../../../shared/models/worktree";
import type { WorkspaceState } from "./workspace-state";
import type {
	PersistedProcessSession,
	PersistedSavedWorkspace,
	PersistedWorktreeSession,
	WorkspaceSnapshot,
} from "../../../../shared/models/persisted-workspace-state";

/**
 * A pending worktree-session restore, tagged with the id of the workspace that
 * owns it. The renderer keeps ALL unvisited (and missing-worktree) sessions in a
 * single pending map keyed by worktreeId; the tag lets the persist path route
 * each pending session back into its owning workspace's snapshot (spec §4.4),
 * even for non-active workspaces hydrated in the background.
 */
export type PendingRestoreEntry = {
	workspaceId: string;
	session: PersistedWorktreeSession;
};

/**
 * Returns true when the loaded repo likely corresponds to the saved snapshot,
 * even if the filesystem path has changed (e.g. after a rename/move).
 */
export function shouldReattachSnapshot(
	repo: { repoId: string | null; name: string },
	snapshot: WorkspaceSnapshot | null,
): boolean {
	if (!snapshot) return false;
	// When either side has a repoId, use strict identity comparison.
	// Basename fallback only triggers when BOTH sides lack a repoId.
	if (snapshot.repoId || repo.repoId) return snapshot.repoId === repo.repoId;
	const savedName = snapshot.repositoryPath.split("/").filter(Boolean).at(-1);
	return savedName !== undefined && savedName === repo.name;
}

type ListedWorktree = Pick<Worktree, "id" | "isMain">;

/**
 * Whether the repository of a workspace, opened at `path` with sessions in
 * `worktreeIds`, now lies in another folder. A workspace can also be opened at
 * a linked worktree, or at a path that leads there through a link.
 */
export function hasRepositoryMoved(
	path: string,
	worktreeIds: string[],
	worktrees: ListedWorktree[],
): boolean {
	return !worktrees.some(
		({ id, isMain }) => id === path || (isMain && worktreeIds.includes(id)),
	);
}

/**
 * A saved workspace as it is opened at `rootPath` now. If its repository has
 * moved, the ids of its worktrees, which are paths, move along; `movedIds` has
 * the new id of each. An id that git still lists stays: after a move git can
 * go on naming a linked worktree by its old path. So does one whose new id
 * another session has.
 *
 * A linked worktree also moves without the main one, and takes along those
 * inside its folder. Nothing but the folder that is opened tells where to, so
 * only the one it was saved at is followed.
 */
export function relocateSnapshot(
	saved: WorkspaceSnapshot,
	rootPath: string,
	worktrees: ListedWorktree[],
): { snapshot: WorkspaceSnapshot; movedIds: Record<string, string> } {
	const savedIds = saved.worktreeSessions.map(({ worktreeId }) => worktreeId);
	const movedIds: Record<string, string> = {};
	const currentId = (id: string) => movedIds[id] ?? id;
	const isListed = (id: string) => worktrees.some((entry) => entry.id === id);
	const hasSession = (id: string) => savedIds.map(currentId).includes(id);
	const moveFolder = (from: string, to: string) => {
		for (const savedId of new Set([saved.selectedWorktreeId, ...savedIds])) {
			if (!savedId) continue;
			const id = currentId(savedId);
			if (isListed(id)) continue;
			if (id !== from && !id.startsWith(`${from}/`)) continue;
			const movedId = to + id.slice(from.length);
			if (!hasSession(movedId)) movedIds[savedId] = movedId;
		}
	};

	if (hasRepositoryMoved(saved.repositoryPath, savedIds, worktrees)) {
		// Sessions are saved in git's order, the main worktree first.
		const from = savedIds.includes(saved.repositoryPath)
			? savedIds[0]
			: saved.repositoryPath;
		moveFolder(from, worktrees.find(({ isMain }) => isMain)?.id ?? rootPath);
	}
	const savedAt = currentId(saved.repositoryPath);
	const wasLinked = savedIds.indexOf(saved.repositoryPath) > 0;
	const isLinked = worktrees.some(
		({ id, isMain }) => id === rootPath && !isMain,
	);
	if (wasLinked && isLinked && !isListed(savedAt) && !hasSession(rootPath)) {
		moveFolder(savedAt, rootPath);
	}

	return {
		snapshot: {
			...saved,
			repositoryPath: rootPath,
			selectedWorktreeId:
				saved.selectedWorktreeId && currentId(saved.selectedWorktreeId),
			worktreeSessions: saved.worktreeSessions.map((session) => ({
				...session,
				worktreeId: currentId(session.worktreeId),
			})),
		},
		movedIds,
	};
}

export function buildWorkspaceSnapshot(
	repositoryPath: string,
	repoId: string | null,
	state: WorkspaceState,
): WorkspaceSnapshot {
	return {
		repositoryPath,
		repoId,
		selectedWorktreeId: state.selectedWorktreeId,
		commandPresets: state.commandPresets,
		worktreeSessions: Object.values(state.sessionsByWorktreeId).map(
			(session) => ({
				worktreeId: session.worktreeId,
				title: session.title,
				note: session.note,
				reviewMode: session.reviewMode,
				viewerOpen: session.viewerOpen,
				viewerFull: session.viewerFull,
				filesPaneMode: session.filesPaneMode,
				viewerMode: session.viewerMode,
				selectedFilePath: session.selectedFilePath,
				selectedChangedFilePath: session.selectedChangedFilePath,
				selectedCommitSha: session.selectedCommitSha,
				selectedCommitFilePath: session.selectedCommitFilePath,
				activeProcessSessionId: session.activeProcessSessionId,
				terminalLayoutId: session.terminalLayoutId,
				slotProcessIds: session.slotProcessIds,
				reviewSidebarWidth: session.reviewSidebarWidth,
				reviewedFiles: session.reviewedFiles,
				reviewOverviewExpanded: session.reviewOverviewExpanded,
				nextAdHocNumber:
					state.nextAdHocNumberByWorktreeId[session.worktreeId] ?? 1,
				processSessions: session.processSessionIds
					.map((id) => state.processSessionsById[id])
					.filter(
						(process): process is NonNullable<typeof process> => !!process,
					)
					.map<PersistedProcessSession>((process) => ({
						id: process.id,
						origin: process.origin,
						presetId: process.presetId,
						label: process.label,
						command: process.command,
						pinned: process.pinned,
						terminalSessionId: process.terminalSessionId,
						resumeCommand: process.resumeCommand,
					})),
			}),
		),
	};
}

export function buildSavedWorkspace(
	workspaceId: string,
	repositoryPath: string,
	repoId: string | null,
	state: WorkspaceState,
): PersistedSavedWorkspace {
	return {
		workspaceId,
		repositoryPath,
		repoId,
		snapshot: buildWorkspaceSnapshot(repositoryPath, repoId, state),
	};
}

/**
 * Spec §4.4: a pending (unvisited, or missing-worktree) session must survive
 * EVERY persist write, for non-active workspaces too. `workspace/restoreSnapshot`
 * only ever materialises the SELECTED worktree into live state — every other
 * worktree's session in `saved` is a present-but-empty placeholder produced by
 * `buildWorkspaceSnapshot`. A pending entry means "the live copy is an
 * unmaterialized placeholder", so pending sessions are replacement-wins: for
 * each pending session, replace the saved snapshot's session with the same
 * `worktreeId` (or append it when no such session exists). Returns the SAME
 * `saved` reference only when `pending` is empty, so callers avoid needless
 * re-serialisation churn.
 */
export function mergePendingIntoSaved(
	saved: PersistedSavedWorkspace,
	pending: PersistedWorktreeSession[],
): PersistedSavedWorkspace {
	if (pending.length === 0) return saved;

	const pendingByWorktreeId = new Map(
		pending.map((session) => [session.worktreeId, session]),
	);
	const existingIds = new Set(
		saved.snapshot.worktreeSessions.map((session) => session.worktreeId),
	);
	const merged = saved.snapshot.worktreeSessions.map(
		(session) => pendingByWorktreeId.get(session.worktreeId) ?? session,
	);
	for (const session of pendingByWorktreeId.values()) {
		if (!existingIds.has(session.worktreeId)) {
			merged.push(session);
		}
	}

	return {
		...saved,
		snapshot: {
			...saved.snapshot,
			worktreeSessions: merged,
		},
	};
}

export function findSavedWorkspaceMatch(
	saved: PersistedSavedWorkspace,
	repo: { repoId: string | null; rootPath: string; name: string },
): boolean {
	if (saved.repoId || repo.repoId) return saved.repoId === repo.repoId;
	return saved.repositoryPath === repo.rootPath;
}
