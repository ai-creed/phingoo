import { useCallback, useLayoutEffect, useRef } from "react";
import type { Dispatch, SetStateAction } from "react";
import type { AppWorkspace } from "../../../shared/models/app-workspace";
import type { Repository } from "../../../shared/models/repository";
import type {
	PersistedProcessSession,
	PersistedSavedWorkspace,
	PersistedWorkspaceStateV2,
	PersistedWorktreeSession,
	RestorePreference,
	WorkspaceSnapshot,
} from "../../../shared/models/persisted-workspace-state";
import type { TerminalSession } from "../../../shared/models/terminal-session";
import { isRetiredLaunchCommand } from "../../../shared/models/retired-provider";
import type { Worktree } from "../../../shared/models/worktree";
import {
	repository as repositoryClient,
	reviewComments,
	terminals,
	workspace,
} from "../../lib/desktop-client";
import {
	hasRepositoryMoved,
	relocateSnapshot,
	shouldReattachSnapshot,
	type PendingRestoreEntry,
} from "../../features/workspace/logic/workspace-persistence";
import {
	createWorkspaceState,
	workspaceReducer,
	type WorkspaceState,
} from "../../features/workspace/logic/workspace-state";
import { commandSubmitKey } from "../../lib/command-submit-key";
import { describeRepositoryLoadError } from "../../features/repository/describe-repository-load-error";
import { logRendererShellEvent } from "../../features/terminals/logic/shell-event-logger";
import { logBindingChange } from "../logging/log-binding-change";
import type { AgentResumeMode } from "../../../shared/models/persisted-settings";
import {
	AGENT_BINARIES,
	validateResumeCommand,
} from "../../../shared/models/resume-command";
import type { UseActiveWorkspace } from "./use-active-workspace";
import type { UsePendingRestores } from "./use-pending-restores";

type StartupMode = "loading" | "prompt" | "ready";

type Options = Pick<
	UseActiveWorkspace,
	| "appWorkspaces"
	| "appWorkspacesRef"
	| "dispatchAppWorkspaces"
	| "createScopedWorkspaceDispatch"
	| "getWorkspaceStateById"
> & {
	// Saved-snapshot / restore state
	savedSnapshot: WorkspaceSnapshot | null;
	savedDormantWorkspaces: PersistedSavedWorkspace[];
	setSavedSnapshot: Dispatch<SetStateAction<WorkspaceSnapshot | null>>;
	setRestorePreference: Dispatch<SetStateAction<RestorePreference>>;
	pendingRestoreSessions: UsePendingRestores["pendingRestoreSessions"];
	pendingRestoreSessionsRef: UsePendingRestores["pendingRestoreSessionsRef"];
	setPendingRestoreSessions: UsePendingRestores["setPendingRestoreSessions"];
	// Settings-store write-through (Task 4): called whenever the user makes a
	// new restore-preference decision, alongside the existing legacy
	// workspace-state write, so the settings store stays authoritative for the
	// next launch's `useStartupRestore`.
	persistRestorePreference: (preference: RestorePreference) => void;

	// Misc UI state setters
	setStartupMode: Dispatch<SetStateAction<StartupMode>>;
	setStartupError: Dispatch<SetStateAction<string | null>>;
	setError: Dispatch<SetStateAction<string | null>>;
	setRestoreWarning: Dispatch<SetStateAction<string | null>>;
	setWorkspacePickerOpen: Dispatch<SetStateAction<boolean>>;

	// Terminal-runtime hooks (from useTerminalRuntime)
	createSession: (
		workspaceId: string,
		worktreeId: string,
		worktreePath: string,
	) => Promise<TerminalSession>;
	sendInput: (terminalSessionId: string, data: string) => Promise<void>;
	adoptSession: (session: TerminalSession) => void;
	stopSession: (terminalSessionId: string) => Promise<void>;
	removeSession: (terminalSessionId: string) => void;

	// Default-shell housekeeping (from useDefaultShellOnEmptyWorktree)
	resetDefaultShellEnsured: () => void;

	// Task 13: agent-resume setting, for every saved terminal that is reopened.
	agentResume: AgentResumeMode;
};

export type UseWorkspaceLifecycle = {
	/**
	 * Selects a workspace, loading it first if need be. Resolves to the id it is
	 * registered under by then, or to null when there is no such workspace.
	 */
	activateWorkspace: (workspaceId: string) => Promise<string | null>;
	/**
	 * Hydrate a dormant workspace in the background WITHOUT selecting it: opens
	 * the repository, restores its snapshot into a fresh workspace state, and
	 * registers it with `hydrationState: "inactiveLive"`. Every saved worktree
	 * session (including the snapshot's selected one) is added to the pending
	 * restore map so terminals stay lazy until the user first visits a worktree.
	 * Resolves `true` when the workspace ends hydrated (or already was), `false`
	 * on load error (the target is re-registered `dormant` with a `loadError`).
	 */
	hydrateWorkspace: (workspaceId: string) => Promise<boolean>;
	handleLoadPath: (path: string) => Promise<void>;
	restoreWorkspace: (
		snapshot: WorkspaceSnapshot,
		nextPreference: RestorePreference,
		dormantWorkspaces?: PersistedSavedWorkspace[],
	) => Promise<void>;
	handleRestoreDecision: (input: {
		shouldRestore: boolean;
		rememberChoice: boolean;
	}) => Promise<void>;
	/**
	 * Opens a saved session if that is still to be done: its content at once, its
	 * terminals by the time this resolves. A session on the screen is opened by
	 * itself; this is for those who cannot wait for the render, or who wait for
	 * the terminals.
	 */
	openSavedSession: (workspaceId: string, worktreeId: string) => Promise<void>;
};

type OpenedRepository = {
	workspaceId: string;
	repository: Repository;
	worktrees: Worktree[];
};

async function openRepositoryAt(path: string): Promise<OpenedRepository> {
	const { workspaceId, repository } = await workspace.openRepository(path);
	const worktrees = await repositoryClient.listWorktrees(workspaceId);
	return { workspaceId, repository, worktrees };
}

/** What was saved of a repository, moved to the folder it is opened in now. */
async function restoreInto(
	{ workspaceId, repository, worktrees }: OpenedRepository,
	original: WorkspaceSnapshot | null | undefined,
): Promise<{ snapshot: WorkspaceSnapshot | null; state: WorkspaceState }> {
	const fresh = createWorkspaceState(worktrees);
	if (!original) return { snapshot: null, state: fresh };

	const { snapshot: relocated, movedIds } = relocateSnapshot(
		original,
		repository.rootPath,
		worktrees,
	);
	const snapshot = { ...relocated, repoId: repository.repoId };
	if (Object.keys(movedIds).length > 0) {
		try {
			await reviewComments.rebaseWorktreeIds(movedIds);
		} catch (err) {
			console.warn("[review] rebase IPC failed", err);
		}
	}
	const state = workspaceReducer(fresh, {
		type: "workspace/restoreSnapshot",
		worktrees,
		snapshot,
		workspaceId,
	});
	return { snapshot, state };
}

/** What to say about a workspace that was found again by its new path. */
function recoveryWarning(
	{ repository, worktrees }: OpenedRepository,
	{ selectedWorktreeId, worktreeSessions }: WorkspaceSnapshot,
): string | null {
	if (!selectedWorktreeId) return null;
	const degradedNote = !repository.repoId
		? " Repository identity could not be verified — future recovery will rely on folder name matching."
		: "";
	if (!worktrees.some(({ id }) => id === selectedWorktreeId)) {
		return `Recovered the previous workspace, but the selected worktree is no longer available.${degradedNote}`;
	}
	return worktreeSessions.some(
		({ worktreeId }) => worktreeId === selectedWorktreeId,
	)
		? `Recovered your previous workspace after the repository path changed.${degradedNote}`
		: null;
}

/**
 * The pending entries of a workspace, tagged with its id, so the persist path
 * can route each session back into the correct workspace snapshot (spec §4.4) —
 * even for non-active workspaces.
 */
function pendingEntries(
	workspaceId: string,
	snapshot: WorkspaceSnapshot | null,
): Record<string, PendingRestoreEntry> {
	return Object.fromEntries(
		(snapshot?.worktreeSessions ?? []).map((session) => [
			session.worktreeId,
			{ workspaceId, session },
		]),
	);
}

/**
 * Drops every pending entry owned by `workspaceId`, preserving entries
 * belonging to other workspaces untouched. A (re)load of one workspace must
 * only ever replace THAT workspace's slice of the pending map — the map is
 * shared across the whole registry (background hydration populates entries
 * for workspaces other than the one currently loading), so a full
 * replace/clear here would silently drop other workspaces' unvisited
 * sessions, and their next persist write would serialize placeholder state.
 */
function prunePendingForWorkspace(
	prev: Record<string, PendingRestoreEntry>,
	workspaceId: string,
): Record<string, PendingRestoreEntry> {
	const pruned: Record<string, PendingRestoreEntry> = {};
	for (const [worktreeId, entry] of Object.entries(prev)) {
		if (entry.workspaceId !== workspaceId) pruned[worktreeId] = entry;
	}
	return pruned;
}

/**
 * Bundle of workspace-level lifecycle handlers: activate (hydrate dormant),
 * load a brand-new repository, restore from snapshot, drive the post-prompt
 * decision, and recreate persisted process sessions inside a worktree.
 *
 * These functions all share refs into the workspace registry and call into
 * terminal-runtime + default-shell hooks, which is why they are colocated
 * here rather than spread across multiple smaller hooks.
 */
export function useWorkspaceLifecycle(options: Options): UseWorkspaceLifecycle {
	const {
		appWorkspaces,
		appWorkspacesRef,
		dispatchAppWorkspaces,
		createScopedWorkspaceDispatch,
		getWorkspaceStateById,
		savedSnapshot,
		savedDormantWorkspaces,
		setSavedSnapshot,
		setRestorePreference,
		pendingRestoreSessions,
		pendingRestoreSessionsRef,
		setPendingRestoreSessions,
		persistRestorePreference,
		setStartupMode,
		setStartupError,
		setError,
		setRestoreWarning,
		setWorkspacePickerOpen,
		createSession,
		sendInput,
		adoptSession,
		stopSession,
		removeSession,
		resetDefaultShellEnsured,
		agentResume,
	} = options;

	const recreatePersistedProcesses = useCallback(
		async (
			worktree: Worktree,
			sessionSnapshot: PersistedWorktreeSession,
			targetWorkspaceId: string,
		) => {
			// Not the selected workspace's: the operator can leave meanwhile.
			const dispatch = createScopedWorkspaceDispatch(targetWorkspaceId);
			// Its pane can be closed, or restarted, at any time.
			const needsTerminal = ({ id }: PersistedProcessSession) =>
				getWorkspaceStateById(targetWorkspaceId)?.processSessionsById[id]
					?.terminalSessionId === null;
			const discard = async (terminalSessionId: string) => {
				try {
					await stopSession(terminalSessionId);
				} catch {
					// best effort
				}
				removeSession(terminalSessionId);
			};
			const processes = sessionSnapshot.processSessions.filter(needsTerminal);
			let liveSessions: Map<string, TerminalSession> = new Map();
			try {
				void logRendererShellEvent({
					event: "renderer-reconnect-list-start",
					windowId: null,
					data: { targetWorkspaceId },
				});
				const list = await terminals.list(targetWorkspaceId);
				liveSessions = new Map(list.map((session) => [session.id, session]));
				void logRendererShellEvent({
					event: "renderer-reconnect-list-success",
					windowId: null,
					data: {
						targetWorkspaceId,
						liveBackendSessionIds: list.map((s) => s.id),
					},
				});
			} catch {
				// Fall back to fresh creation when the backend cannot enumerate sessions.
			}

			for (const process of processes) {
				try {
					const liveSession = process.terminalSessionId
						? liveSessions.get(process.terminalSessionId)
						: undefined;
					if (!needsTerminal(process)) {
						if (liveSession) await discard(liveSession.id);
						continue;
					}

					if (liveSession) {
						void logRendererShellEvent({
							event: "renderer-reconnect-adopt",
							windowId: null,
							reasonKind: "system_reconnect",
							reason: "renderer_reload",
							data: {
								terminalSessionId: liveSession.id,
								processId: process.id,
							},
						});
						void logBindingChange({
							reasonKind: "system_reconnect",
							reason: "renderer_reload",
							isExpected: true,
							expectedBecause: "renderer_reload_reconnect",
							previousBinding: null,
							nextBinding: {
								terminalSessionId: liveSession.id,
								processId: process.id,
								targetWorkspaceId,
							},
						});
						adoptSession(liveSession);
						dispatch({
							type: "session/replaceProcessTerminal",
							processId: process.id,
							terminalSessionId: liveSession.id,
						});
						const processStatus =
							liveSession.status === "error"
								? "error"
								: liveSession.status === "exited"
									? "exited"
									: "running";
						// `at` intentionally omitted: reducer falls back to lastActivityAt.
						// Passing Date.now() here would over-retire reasons from the disconnect gap.
						dispatch({
							type: "session/updateProcessStatus",
							processId: process.id,
							status: processStatus,
							exitCode: liveSession.exitCode,
						});
					} else {
						void logRendererShellEvent({
							event: "renderer-reconnect-fallback-create",
							windowId: null,
							reasonKind: "system_reconnect",
							reason: "renderer_reload",
							data: { processId: process.id, worktreeId: worktree.id },
						});
						const terminal = await createSession(
							targetWorkspaceId,
							worktree.id,
							worktree.path,
						);
						if (!needsTerminal(process)) {
							await discard(terminal.id);
							continue;
						}
						dispatch({
							type: "session/replaceProcessTerminal",
							processId: process.id,
							terminalSessionId: terminal.id,
						});
						dispatch({
							type: "session/updateProcessStatus",
							processId: process.id,
							status: "running",
							exitCode: null,
						});

						// Spec §5.5: re-validate at EVERY replay point, never trust a
						// stored handle — it may predate a validation-rule change or have
						// been hand-edited on disk. This is one of two mandatory
						// re-validation points; the other is the manual affordance's
						// onClick in SessionSidebar.
						const validatedResume =
							process.resumeCommand &&
							validateResumeCommand(process.resumeCommand, AGENT_BINARIES).ok
								? process.resumeCommand
								: null;

						if (validatedResume && agentResume === "auto") {
							// `\r` on Windows, `\n` elsewhere — see commandSubmitKey.
							await sendInput(
								terminal.id,
								`${validatedResume}${commandSubmitKey()}`,
							);
						} else if (validatedResume && agentResume === "manual") {
							// Manual mode must NOT auto-launch process.command either — that
							// would start a NEW agent conversation, and the affordance's
							// later --resume would no longer target the pane's visible
							// state. The shell stays bare; the affordance types the resume
							// command on click.
							dispatch({
								type: "session/setResumePending",
								processId: process.id,
								resumePending: true,
							});
						} else if (
							process.command &&
							!isRetiredLaunchCommand(process.command)
						) {
							// `off`, or `auto`/`manual` with no validated resume handle —
							// today's behavior: replay the original launch command, except
							// one saved for the removed agent, which reopens as a bare shell.
							await sendInput(
								terminal.id,
								`${process.command}${commandSubmitKey()}`,
							);
						}
					}
				} catch {
					// `at` intentionally omitted: reducer falls back to lastActivityAt.
					// Passing Date.now() here would over-retire reasons from the disconnect gap.
					dispatch({
						type: "session/updateProcessStatus",
						processId: process.id,
						status: "error",
						exitCode: null,
					});
				}
			}
		},
		[
			createScopedWorkspaceDispatch,
			getWorkspaceStateById,
			adoptSession,
			createSession,
			sendInput,
			stopSession,
			removeSession,
			agentResume,
		],
	);

	/** Selects a workspace if it is loaded, and tells whether it is. */
	const selectLoaded = useCallback(
		(workspaceId: string): boolean => {
			const { workspacesById } = appWorkspacesRef.current;
			if (!workspacesById[workspaceId]?.workspaceState) return false;
			dispatchAppWorkspaces({ type: "workspace/select", workspaceId });
			return true;
		},
		[appWorkspacesRef, dispatchAppWorkspaces],
	);

	// The sessions whose terminals are opening, by worktree.
	const openingsRef = useRef(new Map<string, Promise<void>>());

	/** Whoever comes first opens the session, the others wait for its terminals. */
	const openSavedSession = useCallback(
		async (workspaceId: string, worktreeId: string) => {
			const worktree = appWorkspacesRef.current.workspacesById[
				workspaceId
			]?.worktrees.find(({ id }) => id === worktreeId);
			const pending = pendingRestoreSessionsRef.current[worktreeId];
			const openings = openingsRef.current;
			if (!worktree || !pending) return openings.get(worktreeId);

			setPendingRestoreSessions(({ [worktreeId]: _opened, ...rest }) => rest);
			createScopedWorkspaceDispatch(workspaceId)({
				type: "session/restoreSnapshot",
				workspaceId,
				snapshot: pending.session,
			});
			const opening = recreatePersistedProcesses(
				worktree,
				pending.session,
				workspaceId,
			);
			openings.set(worktreeId, opening);
			await opening;
			if (openings.get(worktreeId) === opening) openings.delete(worktreeId);
		},
		[
			appWorkspacesRef,
			createScopedWorkspaceDispatch,
			pendingRestoreSessionsRef,
			setPendingRestoreSessions,
			recreatePersistedProcesses,
		],
	);

	// Whichever way a session comes on the screen. Before the paint: opening it
	// replaces its content, so nothing may be typed into it until then.
	useLayoutEffect(() => {
		const { activeWorkspaceId, workspacesById } = appWorkspaces;
		if (!activeWorkspaceId) return;
		const shownId =
			workspacesById[activeWorkspaceId]?.workspaceState?.selectedWorktreeId;
		if (shownId && pendingRestoreSessions[shownId]) {
			void openSavedSession(activeWorkspaceId, shownId);
		}
	}, [appWorkspaces, pendingRestoreSessions, openSavedSession]);

	/**
	 * Selects the workspace of an opened repository, with its sessions as they
	 * were saved in `original`, and resolves to what it has restored. `entry` is
	 * its place in the sidebar, if it has one.
	 */
	const selectOpened = useCallback(
		async (
			opened: OpenedRepository,
			original: WorkspaceSnapshot | null | undefined,
			entry: AppWorkspace | undefined,
		): Promise<WorkspaceSnapshot | null> => {
			const { workspaceId, repository, worktrees } = opened;
			const { state, snapshot } = await restoreInto(opened, original);

			// Loaded by other means during the awaits up to here: it may have been
			// used since, and the saved snapshot would undo that.
			if (selectLoaded(workspaceId)) return null;

			dispatchAppWorkspaces({
				type: "workspace/register",
				workspace: {
					workspaceId,
					repository,
					worktrees,
					workspaceState: state,
					persistedSnapshot: entry?.persistedSnapshot ?? null,
					hydrationState: "active",
					loadError: null,
				},
			});
			dispatchAppWorkspaces({ type: "workspace/select", workspaceId });
			if (entry && entry.workspaceId !== workspaceId) {
				dispatchAppWorkspaces({
					type: "workspace/remove",
					workspaceId: entry.workspaceId,
				});
			}
			setPendingRestoreSessions((prev) => ({
				...prunePendingForWorkspace(prev, workspaceId),
				...pendingEntries(workspaceId, snapshot),
			}));
			if (snapshot) setSavedSnapshot(snapshot);
			else resetDefaultShellEnsured();
			return snapshot;
		},
		[
			dispatchAppWorkspaces,
			setPendingRestoreSessions,
			setSavedSnapshot,
			selectLoaded,
			resetDefaultShellEnsured,
		],
	);

	/** Resolves to the id that the workspace is registered under. */
	const loadDormantWorkspace = useCallback(
		async (target: AppWorkspace): Promise<string> => {
			const opened = await openRepositoryAt(target.repository.rootPath);
			const { workspaceId } = opened;
			await selectOpened(opened, target.persistedSnapshot?.snapshot, target);
			// A jump goes on to another session once this one has its terminals.
			const shownId = getWorkspaceStateById(workspaceId)?.selectedWorktreeId;
			if (shownId) await openSavedSession(workspaceId, shownId);
			return workspaceId;
		},
		[selectOpened, getWorkspaceStateById, openSavedSession],
	);

	// The loads that are running, by the workspace they were asked for. Each
	// restores the saved sessions, so whoever comes second waits for the first.
	const loadsRef = useRef(new Map<string, Promise<string>>());

	const activateWorkspace = useCallback(
		async (workspaceId: string): Promise<string | null> => {
			if (selectLoaded(workspaceId)) return workspaceId;
			const target = appWorkspacesRef.current.workspacesById[workspaceId];
			if (!target) return null;

			const running = loadsRef.current.get(workspaceId);
			if (running) return running;
			const load = loadDormantWorkspace(target).finally(() =>
				loadsRef.current.delete(workspaceId),
			);
			loadsRef.current.set(workspaceId, load);
			return load;
		},
		[appWorkspacesRef, selectLoaded, loadDormantWorkspace],
	);

	/**
	 * Waits for the load of a workspace that somebody else has asked for, if one
	 * is running. True when it is loaded; a failure is only theirs to report.
	 */
	const loadedByAnother = useCallback(
		async (workspaceId: string): Promise<boolean> => {
			const running = loadsRef.current.get(workspaceId);
			if (!running) return false;
			return running.then(
				() => true,
				() => false,
			);
		},
		[],
	);

	const hydrateWorkspace = useCallback(
		async (workspaceId: string): Promise<boolean> => {
			const target = appWorkspacesRef.current.workspacesById[workspaceId];
			if (!target) return false;
			// Already live (active or previously-hydrated inactiveLive) — nothing to do.
			if (target.workspaceState) return true;

			try {
				// An activation owns the workspace, whether it began before or, as
				// below, meanwhile.
				if (await loadedByAnother(workspaceId)) return true;
				const opened = await openRepositoryAt(target.repository.rootPath);
				const { workspaceId: openedId, repository, worktrees } = opened;
				const { state, snapshot } = await restoreInto(
					opened,
					target.persistedSnapshot?.snapshot,
				);

				// Race hardening: between the awaits above, a user click can run
				// activateWorkspace on this same workspace (matched either by the
				// original `workspaceId` or the possibly-drifted `openedId`). If it
				// already registered live state, registering here as inactiveLive
				// would downgrade the now-active workspace and clobber its state.
				// Bail out without registering, removing, or touching the pending
				// map — activateWorkspace owns this workspace now.
				if (await loadedByAnother(workspaceId)) return true;
				const liveNow =
					appWorkspacesRef.current.workspacesById[workspaceId]
						?.workspaceState ??
					appWorkspacesRef.current.workspacesById[openedId]?.workspaceState;
				if (liveNow) return true;

				// Register as inactiveLive — deliberately NO workspace/select: this
				// workspace is hydrated in the background and must not become active.
				dispatchAppWorkspaces({
					type: "workspace/register",
					workspace: {
						workspaceId: openedId,
						repository,
						worktrees,
						workspaceState: state,
						persistedSnapshot: target.persistedSnapshot,
						hydrationState: "inactiveLive",
						loadError: null,
					},
				});
				// Canonical-id drift: the reopened workspace resolved to a different
				// id than the dormant stub — drop the stale entry (mirrors
				// activateWorkspace's `openedId !== workspaceId` handling).
				if (openedId !== workspaceId) {
					dispatchAppWorkspaces({ type: "workspace/remove", workspaceId });
				}

				// Terminals are lazy: EVERY saved session — including the snapshot's
				// own selected worktree — becomes pending, so nothing spawns until the
				// user first visits a worktree. Entries are tagged with the owning
				// workspace id so persist writes re-serialise them into the right
				// snapshot even while this workspace is not active (spec §4.4).
				setPendingRestoreSessions((prev) => ({
					...prev,
					...pendingEntries(openedId, snapshot),
				}));
				return true;
			} catch (err) {
				// Race hardening (mirrors the success-path check above): a transient
				// failure in THIS call (e.g. listWorktrees rejecting) can race a
				// concurrent activateWorkspace that already won and registered the
				// workspace live. Re-registering dormant+loadError here would
				// downgrade that now-active workspace. Bail without touching the
				// registry — activateWorkspace owns this workspace now.
				const current = appWorkspacesRef.current.workspacesById[workspaceId];
				if (current?.workspaceState) return true;
				// Removed by the operator, or by a load that found its new id.
				if (!current) return false;
				dispatchAppWorkspaces({
					type: "workspace/register",
					workspace: {
						...target,
						loadError: String(err),
						hydrationState: "dormant",
					},
				});
				return false;
			}
		},
		[
			appWorkspacesRef,
			dispatchAppWorkspaces,
			setPendingRestoreSessions,
			loadedByAnother,
		],
	);

	const handleLoadPath = useCallback(
		async (path: string) => {
			const { workspaceId, repository } = await workspace.openRepository(path);
			const finish = () => {
				setError(null);
				setStartupError(null);
				setWorkspacePickerOpen(false);
			};

			// If the same workspace is already active, just close the picker without
			// re-loading — preserve all in-progress session state.
			const { activeWorkspaceId, workspacesById } = appWorkspacesRef.current;
			if (
				workspaceId === activeWorkspaceId &&
				workspacesById[workspaceId]?.workspaceState
			) {
				finish();
				return;
			}

			const worktrees = await repositoryClient.listWorktrees(workspaceId);
			const opened = { workspaceId, repository, worktrees };
			const entry = appWorkspacesRef.current.workspacesById[workspaceId];
			const hasMoved =
				entry?.workspaceState &&
				hasRepositoryMoved(
					entry.repository.rootPath,
					Object.keys(entry.workspaceState.sessionsByWorktreeId),
					worktrees,
				);
			if (hasMoved) {
				// Sessions in use cannot follow their repository to another folder.
				dispatchAppWorkspaces({
					type: "workspace/register",
					workspace: { ...entry, workspaceState: null },
				});
			}
			const found =
				(!entry || hasMoved) &&
				shouldReattachSnapshot(repository, savedSnapshot)
					? savedSnapshot
					: null;
			const restored = await selectOpened(
				opened,
				found ?? entry?.persistedSnapshot?.snapshot,
				entry,
			);
			setRestoreWarning(found && restored && recoveryWarning(opened, restored));
			finish();
		},
		[
			appWorkspacesRef,
			savedSnapshot,
			dispatchAppWorkspaces,
			selectOpened,
			setError,
			setStartupError,
			setRestoreWarning,
			setWorkspacePickerOpen,
		],
	);

	const restoreWorkspace = useCallback(
		async (
			snapshot: WorkspaceSnapshot,
			nextPreference: RestorePreference,
			dormantWorkspaces: PersistedSavedWorkspace[] = [],
		) => {
			try {
				const { workspaceId: restoredWorkspaceId, repository: restoredRepo } =
					await workspace.openRepository(snapshot.repositoryPath);
				const wts = await repositoryClient.listWorktrees(restoredWorkspaceId);

				const initialState = createWorkspaceState(wts);
				const stateWithSnapshot = workspaceReducer(initialState, {
					type: "workspace/restoreSnapshot",
					worktrees: wts,
					snapshot,
					workspaceId: restoredWorkspaceId,
				});

				dispatchAppWorkspaces({
					type: "workspace/register",
					workspace: {
						workspaceId: restoredWorkspaceId,
						repository: restoredRepo,
						worktrees: wts,
						workspaceState: stateWithSnapshot,
						persistedSnapshot: null,
						hydrationState: "active",
						loadError: null,
					},
				});
				dispatchAppWorkspaces({
					type: "workspace/select",
					workspaceId: restoredWorkspaceId,
				});

				// Register non-active saved workspaces as dormant so they appear in the
				// grouped sessions sidebar immediately after restore, without re-opening them.
				for (const saved of dormantWorkspaces) {
					dispatchAppWorkspaces({
						type: "workspace/register",
						workspace: {
							workspaceId: saved.workspaceId,
							repository: {
								id: saved.workspaceId,
								name:
									saved.repositoryPath.split("/").filter(Boolean).at(-1) ??
									saved.repositoryPath,
								rootPath: saved.repositoryPath,
								repoId: saved.repoId ?? null,
							},
							worktrees: [],
							workspaceState: null,
							persistedSnapshot: saved,
							hydrationState: "dormant",
							loadError: null,
						},
					});
				}

				// Those of missing worktrees as well: only a pending session is saved
				// again when the workspace has no worktree for it.
				setPendingRestoreSessions(
					pendingEntries(restoredWorkspaceId, snapshot),
				);
				setRestorePreference(nextPreference);
				setSavedSnapshot(snapshot);
				setStartupMode("ready");
				setStartupError(null);

				const { selectedWorktreeId } = snapshot;
				if (
					selectedWorktreeId &&
					!wts.some(({ id }) => id === selectedWorktreeId)
				) {
					setRestoreWarning(
						"Previously selected worktree is no longer available. Opened the first available session instead.",
					);
				}
			} catch (err) {
				const reason = describeRepositoryLoadError(err);
				setStartupError(
					`Could not reopen the previous workspace from its saved path. ${reason} Pick a repository to continue.`,
				);
				// Preserve the snapshot so the user can manually reopen after path changes.
				// Reset to "prompt" so alwaysRestore doesn't loop on a broken path.
				setRestorePreference("prompt");
				setSavedSnapshot(snapshot);
				const fallbackState: PersistedWorkspaceStateV2 = {
					version: 2,
					restorePreference: "prompt",
					activeWorkspaceId: null,
					workspaceOrder: [],
					workspaces: snapshot
						? [
								{
									workspaceId: "fallback",
									repositoryPath: snapshot.repositoryPath,
									repoId: snapshot.repoId ?? null,
									snapshot,
								},
							]
						: [],
				};
				void workspace.writeRestoreState(fallbackState);
				setStartupMode("ready");
			}
		},
		[
			dispatchAppWorkspaces,
			setPendingRestoreSessions,
			setRestorePreference,
			setSavedSnapshot,
			setStartupMode,
			setStartupError,
			setRestoreWarning,
		],
	);

	const handleRestoreDecision = useCallback(
		async (input: { shouldRestore: boolean; rememberChoice: boolean }) => {
			const { shouldRestore, rememberChoice } = input;
			const nextPreference: RestorePreference = rememberChoice
				? shouldRestore
					? "alwaysRestore"
					: "alwaysStartClean"
				: "prompt";
			// Settings-store write-through: persist regardless of which branch
			// below runs, so "restore & remember" (alwaysRestore) is honored on
			// the next launch too, not just "don't restore & remember".
			persistRestorePreference(nextPreference);

			if (!shouldRestore) {
				// Preserve the snapshot so the user can restore it on a future launch
				// if they change their preference back to "prompt" or "alwaysRestore".
				setRestorePreference(nextPreference);
				const nextState: PersistedWorkspaceStateV2 = {
					version: 2,
					restorePreference: nextPreference,
					activeWorkspaceId: null,
					workspaceOrder: savedSnapshot ? ["fallback"] : [],
					workspaces: savedSnapshot
						? [
								{
									workspaceId: "fallback",
									repositoryPath: savedSnapshot.repositoryPath,
									repoId: savedSnapshot.repoId ?? null,
									snapshot: savedSnapshot,
								},
							]
						: [],
				};
				await workspace.writeRestoreState(nextState);
				setStartupMode("ready");
				return;
			}

			if (savedSnapshot) {
				await restoreWorkspace(
					savedSnapshot,
					nextPreference,
					savedDormantWorkspaces,
				);
			}
		},
		[
			savedSnapshot,
			savedDormantWorkspaces,
			setRestorePreference,
			persistRestorePreference,
			setStartupMode,
			restoreWorkspace,
		],
	);

	return {
		activateWorkspace,
		hydrateWorkspace,
		handleLoadPath,
		restoreWorkspace,
		handleRestoreDecision,
		openSavedSession,
	};
}
