import type { AppWorkspace } from "../../../../shared/models/app-workspace";
import type { Repository } from "../../../../shared/models/repository";
import type { Worktree } from "../../../../shared/models/worktree";
import type { WorktreeSession } from "../../../../shared/models/worktree-session";
import {
	pendingSessionOf,
	workspaceReducer,
	type WorkspaceState,
} from "./workspace-state";
import type {
	PersistedProcessSession,
	PersistedSavedWorkspace,
	PersistedWorktreeSession,
	WorkspaceSnapshot,
} from "../../../../shared/models/persisted-workspace-state";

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

/** The worktrees that a workspace has sessions for, in git's order. */
const sessionIdsOf = ({ worktreeSessions }: WorkspaceSnapshot) =>
	worktreeSessions.map(({ worktreeId }) => worktreeId);

/**
 * The main worktree of a listing if the `ids` of the listing before, or of the
 * sessions, do not have it: the root opens another folder than it did then.
 */
export function movedMainId(
	ids: string[],
	worktrees: ListedWorktree[],
): string | undefined {
	if (ids.length === 0) return undefined;
	return worktrees.find(({ id, isMain }) => isMain && !ids.includes(id))?.id;
}

/** What a workspace knows of its repository. */
export type KnownRepository = {
	repoId: string | null;
	/**
	 * Where it can be opened, in this order: at the root, at the one that its
	 * sessions have not followed from yet, and in its main folder.
	 */
	folders: string[];
	/** Its worktrees, the main one first. */
	ids: string[];
};

const known = (
	repoId: string | null | undefined,
	ids: string[],
	...roots: (string | undefined)[]
): KnownRepository => ({
	repoId: repoId ?? null,
	folders: [...new Set([...roots, ids[0]])].filter(
		(path) => !!path,
	) as string[],
	ids,
});

export function knownRepository({
	repository: { repoId, rootPath },
	sessionsRoot,
	worktrees,
	persistedSnapshot,
}: AppWorkspace): KnownRepository {
	const ids =
		worktrees.length > 0 || !persistedSnapshot
			? worktrees.map(({ id }) => id)
			: sessionIdsOf(persistedSnapshot.snapshot);
	return known(repoId, ids, rootPath, sessionsRoot);
}

export const savedRepository = (saved: WorkspaceSnapshot): KnownRepository =>
	known(saved.repoId, sessionIdsOf(saved), saved.repositoryPath);

/**
 * Whether a folder of a known repository opens another one now. One that was
 * cloned again at the path of the former has another id too, and takes over its
 * sessions.
 */
export function leadsElsewhere(
	{ repoId, ids }: KnownRepository,
	opened: Repository,
): boolean {
	return (
		!!repoId &&
		!!opened.repoId &&
		repoId !== opened.repoId &&
		ids.length > 0 &&
		!ids.includes(opened.realPath ?? opened.rootPath)
	);
}

/**
 * Whether a workspace keeps a root that still opens when `addedPath`, another
 * folder of it, is added. The main one replaces it, and any one does if git no
 * longer lists the root as a worktree.
 */
export function keepsRoot(
	entry: AppWorkspace,
	addedPath: string,
	worktrees: ListedWorktree[],
): boolean {
	const { rootPath } = entry.repository;
	const wasListed = knownRepository(entry).ids.includes(rootPath);
	return (
		addedPath !== rootPath &&
		!worktrees.some(({ id, isMain }) => isMain && id === addedPath) &&
		(!wasListed || worktrees.some(({ id }) => id === rootPath))
	);
}

/**
 * Where the worktrees of a workspace are now that it is opened at `rootPath`:
 * the new id of each that has moved. `ids` are those it has sessions for, in
 * git's order, the main worktree first. If that is elsewhere now, the ids, which
 * are paths, move along; the root tells nothing, it can be a link. An id that
 * git still lists stays: after a move git can go on naming a linked worktree by
 * its old path. So does one whose new id another session has.
 *
 * A linked worktree also moves without the main one, and takes along those
 * inside its folder. Nothing but the folder that is opened tells where to, so
 * only the one that the workspace was opened at before is followed.
 */
export function movedWorktreeIds(
	was: { rootPath: string; ids: string[]; selectedId: string | null },
	rootPath: string,
	worktrees: ListedWorktree[],
): Record<string, string> {
	const movedIds: Record<string, string> = {};
	const currentId = (id: string) => movedIds[id] ?? id;
	const isListed = (id: string) => worktrees.some((entry) => entry.id === id);
	const hasSession = (id: string) => was.ids.map(currentId).includes(id);
	const moveFolder = (from: string, to: string) => {
		for (const oldId of new Set([was.selectedId, ...was.ids])) {
			if (!oldId) continue;
			const id = currentId(oldId);
			if (isListed(id)) continue;
			if (id !== from && !id.startsWith(`${from}/`)) continue;
			const movedId = to + id.slice(from.length);
			if (!hasSession(movedId)) movedIds[oldId] = movedId;
		}
	};

	const mainId = movedMainId(was.ids, worktrees);
	if (mainId) moveFolder(was.ids[0], mainId);
	const openedAt = currentId(was.rootPath);
	const wasLinked = was.ids.indexOf(was.rootPath) > 0;
	const isLinked = worktrees.some(
		({ id, isMain }) => id === rootPath && !isMain,
	);
	if (wasLinked && isLinked && !isListed(openedAt) && !hasSession(rootPath)) {
		moveFolder(openedAt, rootPath);
	}
	return movedIds;
}

/**
 * A saved workspace as it is now that `repository` is opened. Behind a link that
 * can be another one, whose folders are not those of the sessions. Without the
 * ids of both, `isSameWorkspace` tells, or a root that was a worktree itself.
 */
export function relocateSnapshot(
	saved: WorkspaceSnapshot,
	{ rootPath, repoId }: Pick<Repository, "rootPath" | "repoId">,
	worktrees: ListedWorktree[],
	isSameWorkspace: boolean,
): { snapshot: WorkspaceSnapshot; movedIds: Record<string, string> } {
	const ids = sessionIdsOf(saved);
	const isSameRepository =
		saved.repoId && repoId
			? saved.repoId === repoId
			: isSameWorkspace || ids.includes(saved.repositoryPath);
	const movedIds = isSameRepository
		? movedWorktreeIds(
				{
					rootPath: saved.repositoryPath,
					ids,
					selectedId: saved.selectedWorktreeId,
				},
				rootPath,
				worktrees,
			)
		: {};
	const currentId = (id: string) => movedIds[id] ?? id;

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

const persistedSession = (
	session: WorktreeSession,
	state: WorkspaceState,
): PersistedWorktreeSession => ({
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
	nextAdHocNumber: state.nextAdHocNumberByWorktreeId[session.worktreeId] ?? 1,
	processSessions: session.processSessionIds
		.map((id) => state.processSessionsById[id])
		.filter((process): process is NonNullable<typeof process> => !!process)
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
});

/**
 * What to save of a session. One that is not opened yet is saved as it was,
 * since the one in its place is still empty.
 */
const savedSession = (
	session: WorktreeSession,
	state: WorkspaceState,
): PersistedWorktreeSession =>
	pendingSessionOf(state, session.worktreeId) ??
	persistedSession(session, state);

/**
 * What to save of a workspace. A session whose worktree is missing is saved as
 * it was (restore spec §4.4).
 */
export function buildWorkspaceSnapshot(
	repositoryPath: string,
	repoId: string | null,
	state: WorkspaceState,
): WorkspaceSnapshot {
	const { sessionsByWorktreeId, pendingRestoreSessions } = state;
	return {
		repositoryPath,
		repoId,
		selectedWorktreeId: state.selectedWorktreeId,
		commandPresets: state.commandPresets,
		worktreeSessions: [
			...Object.values(sessionsByWorktreeId).map((session) =>
				savedSession(session, state),
			),
			...pendingRestoreSessions.filter(
				({ worktreeId }) => !sessionsByWorktreeId[worktreeId],
			),
		],
	};
}

/**
 * A loaded workspace after its worktrees have moved, with `worktrees` as those
 * it has now. As after a load, a session that is not among them waits for its
 * worktree (restore spec §4.4). Its terminals are being stopped, and the main
 * process lists them until they have ended, so it names none to take over.
 */
export function relocateState(
	state: WorkspaceState,
	movedIds: Record<string, string>,
	worktrees: Worktree[],
): WorkspaceState {
	const moved = workspaceReducer(state, {
		type: "workspace/moveWorktrees",
		movedIds,
	});
	const left = workspaceReducer(moved, {
		type: "workspace/reconcileWorktrees",
		worktrees,
		namedIds: moved.awayWorktreeIds,
	});
	const waiting = Object.values(moved.sessionsByWorktreeId)
		.filter(({ worktreeId }) => !left.sessionsByWorktreeId[worktreeId])
		.map((session) => savedSession(session, moved))
		.map((session) => ({
			...session,
			processSessions: session.processSessions.map((process) => ({
				...process,
				terminalSessionId: null,
			})),
		}));
	return {
		...left,
		pendingRestoreSessions: [...left.pendingRestoreSessions, ...waiting],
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

export function findSavedWorkspaceMatch(
	saved: PersistedSavedWorkspace,
	repo: { repoId: string | null; rootPath: string; name: string },
): boolean {
	if (saved.repoId || repo.repoId) return saved.repoId === repo.repoId;
	return saved.repositoryPath === repo.rootPath;
}
