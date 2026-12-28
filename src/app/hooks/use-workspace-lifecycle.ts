import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import type { Dispatch, SetStateAction } from "react";
import type { AppWorkspace } from "../../../shared/models/app-workspace";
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
	folderOf,
	keepsRoot,
	knownRepository,
	leadsElsewhere,
	movedMainId,
	movedWorktreeIds,
	relocateSnapshot,
	savedRepository,
	shouldReattachSnapshot,
} from "../../features/workspace/logic/workspace-persistence";
import {
	createWorkspaceRoots,
	type RegisteredRepository,
} from "../../features/workspace/logic/workspace-roots";
import {
	createWorkspaceState,
	panesOf,
	pendingSessionOf,
	unopenedWithoutWorktree,
	workspaceReducer,
	type WorkspaceState,
} from "../../features/workspace/logic/workspace-state";
import { commandSubmitKey } from "../../lib/command-submit-key";
import { watchJumps } from "../../lib/last-jump";
import { describeRepositoryLoadError } from "../../features/repository/describe-repository-load-error";
import {
	discardPanes,
	discardTerminal,
} from "../../features/terminals/logic/discard-terminal";
import { claimPane } from "../../features/terminals/logic/pane-claims";
import { logRendererShellEvent } from "../../features/terminals/logic/shell-event-logger";
import {
	announceMovedWorktrees,
	hasDirtyInlineEditors,
	hasInlineEditorsRegistered,
	runInlineEditorDirtyGate,
} from "../../features/viewer/inline-editor-registry";
import { logBindingChange } from "../logging/log-binding-change";
import type { AgentResumeMode } from "../../../shared/models/persisted-settings";
import {
	AGENT_BINARIES,
	validateResumeCommand,
} from "../../../shared/models/resume-command";
import type { UseActiveWorkspace } from "./use-active-workspace";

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

/**
 * Finds what to select in a loaded workspace, and returns the step that selects
 * it as the workspace is shown. Throws if it is not there. It is also asked
 * before the operator is: a question about edits needs somewhere to go.
 */
type SelectStep = (workspaceId: string) => () => void;

export type UseWorkspaceLifecycle = {
	/**
	 * Begins a request of the operator to see something, which ends any earlier
	 * one that still waits for its workspace to load. The result tells whether it
	 * is still the latest. Nothing else ends a request, also not a change of the
	 * screen: a creation, a removal or a refresh is not a choice.
	 */
	beginRequest: () => () => boolean;
	/**
	 * The way to a workspace: loads it if need be, asks about unsaved edits and
	 * shows it. Resolves to the id it is registered under by then, or to null when
	 * it is not shown: the operator canceled or asked for something else
	 * meanwhile, or it is gone. What `select` has to know by then is looked up in
	 * `prepare`, once the workspace is loaded and before the operator is asked.
	 */
	activateWorkspace: (
		workspaceId: string,
		select?: SelectStep,
		prepare?: (workspaceId: string) => Promise<void>,
	) => Promise<string | null>;
	/**
	 * Hydrate a dormant workspace in the background WITHOUT selecting it: opens
	 * the repository, restores its snapshot into a fresh workspace state, and
	 * registers it with `hydrationState: "inactiveLive"`. Every saved worktree
	 * session (including the snapshot's selected one) stays pending, so terminals
	 * stay lazy until the user first visits a worktree.
	 * Resolves `true` when the workspace ends hydrated (or already was), `false`
	 * on load error (the target is re-registered `dormant` with a `loadError`).
	 */
	hydrateWorkspace: (workspaceId: string) => Promise<boolean>;
	handleLoadPath: (path: string) => Promise<void>;
	/**
	 * What git lists for a workspace, to bring a loaded one in line with. If its
	 * repository is not where its sessions are, they go along first: applied to
	 * the old ones, the list would end them. Otherwise this opens nothing.
	 */
	readWorktrees: (workspaceId: string) => Promise<{
		worktrees: Worktree[];
		/** All that git names, if a session depends on it, else none. */
		namedIds: string[];
	}>;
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
	 * itself; this is for those who cannot wait for the render. A caller that
	 * knows what runs there passes it: `running` is taken over at once, without
	 * another look-up.
	 */
	openSavedSession: (
		workspaceId: string,
		worktreeId: string,
		running?: TerminalSession[],
	) => Promise<void>;
	/**
	 * Waits until the sessions that are being opened, if any, have taken over what
	 * runs in them. The shells that they start anew can take much longer.
	 */
	sessionsOpened: (workspaceId: string) => Promise<void>;
};

type ClaimedPane = {
	process: PersistedProcessSession;
	/** Not any more once the operator has closed or restarted it. */
	isMine: () => boolean;
};

type OpenedRepository = RegisteredRepository & { worktrees: Worktree[] };

/** What was restored, if anything was saved. Undefined: nothing was registered. */
type Restored = WorkspaceSnapshot | null | undefined;
type Loaded = { workspaceId: string; restored: Restored };

async function rebaseReviewComments(movedIds: Record<string, string>) {
	if (Object.keys(movedIds).length === 0) return;
	try {
		await reviewComments.rebaseWorktreeIds(movedIds);
	} catch (err) {
		console.warn("[review] rebase IPC failed", err);
	}
}

/** What was saved of a repository, moved to the folder it is opened in now. */
async function restoreInto(
	{ workspaceId, repository, worktrees }: OpenedRepository,
	original: WorkspaceSnapshot | null | undefined,
	isSameWorkspace: boolean,
): Promise<{ snapshot: WorkspaceSnapshot | null; state: WorkspaceState }> {
	const fresh = createWorkspaceState(worktrees);
	if (!original) return { snapshot: null, state: fresh };

	const { snapshot: relocated, movedIds } = relocateSnapshot(
		original,
		repository,
		worktrees,
		isSameWorkspace,
	);
	const snapshot = { ...relocated, repoId: repository.repoId };
	await rebaseReviewComments(movedIds);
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

	/** Resolves to the panes whose terminal does not run any more. */
	const takeOverTerminals = useCallback(
		async (
			sessionSnapshot: PersistedWorktreeSession,
			targetWorkspaceId: string,
			running?: TerminalSession[],
		): Promise<ClaimedPane[]> => {
			// Not the selected workspace's: the operator can leave meanwhile.
			const dispatch = createScopedWorkspaceDispatch(targetWorkspaceId);
			const hasPane = ({ id }: PersistedProcessSession) =>
				!!getWorkspaceStateById(targetWorkspaceId)?.processSessionsById[id];
			// The operator can close or restart a pane at any time.
			const panes = sessionSnapshot.processSessions
				.filter(hasPane)
				.map((process) => {
					const isClaimed = claimPane(process.id);
					return { process, isMine: () => isClaimed() && hasPane(process) };
				});
			let listed = running ?? [];
			if (!running) {
				try {
					void logRendererShellEvent({
						event: "renderer-reconnect-list-start",
						windowId: null,
						data: { targetWorkspaceId },
					});
					listed = await terminals.list(targetWorkspaceId);
					void logRendererShellEvent({
						event: "renderer-reconnect-list-success",
						windowId: null,
						data: {
							targetWorkspaceId,
							liveBackendSessionIds: listed.map((s) => s.id),
						},
					});
				} catch {
					// Fall back to fresh creation when the backend cannot enumerate sessions.
				}
			}
			const liveSessions = new Map(
				listed.map((session) => [session.id, session]),
			);
			const liveSessionOf = ({ terminalSessionId }: PersistedProcessSession) =>
				terminalSessionId ? liveSessions.get(terminalSessionId) : undefined;

			// All of them before anything else is waited for: an exit that is reported
			// meanwhile only reaches a terminal that a pane names.
			for (const { process, isMine } of panes) {
				const liveSession = liveSessionOf(process);
				if (!liveSession) continue;
				if (!isMine()) {
					void discardTerminal({ stopSession, removeSession }, liveSession.id);
					continue;
				}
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
			}

			return panes.filter(({ process }) => !liveSessionOf(process));
		},
		[
			createScopedWorkspaceDispatch,
			getWorkspaceStateById,
			adoptSession,
			stopSession,
			removeSession,
		],
	);

	const startTerminals = useCallback(
		async (
			worktree: Worktree,
			panes: ClaimedPane[],
			targetWorkspaceId: string,
		) => {
			const dispatch = createScopedWorkspaceDispatch(targetWorkspaceId);
			for (const { process, isMine } of panes) {
				if (!isMine()) continue;
				try {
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
					if (!isMine()) {
						await discardTerminal({ stopSession, removeSession }, terminal.id);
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
				} catch {
					if (!isMine()) continue;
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
			createSession,
			sendInput,
			stopSession,
			removeSession,
			agentResume,
		],
	);

	// The sessions that still take over their terminals, by workspace and worktree.
	const openingsRef = useRef(new Map<string, Promise<unknown>>());

	const openSavedSession = useCallback(
		async (
			workspaceId: string,
			worktreeId: string,
			running?: TerminalSession[],
		) => {
			const entry = appWorkspacesRef.current.workspacesById[workspaceId];
			const worktree = entry?.worktrees.find(({ id }) => id === worktreeId);
			const snapshot =
				entry?.workspaceState &&
				pendingSessionOf(entry.workspaceState, worktreeId);
			const openings = openingsRef.current;
			const key = JSON.stringify([workspaceId, worktreeId]);
			if (!worktree || !snapshot) return;

			createScopedWorkspaceDispatch(workspaceId)({
				type: "session/restoreSnapshot",
				workspaceId,
				snapshot,
			});
			const opening = takeOverTerminals(snapshot, workspaceId, running);
			openings.set(key, opening);
			const ended = await opening;
			if (openings.get(key) === opening) openings.delete(key);
			await startTerminals(worktree, ended, workspaceId);
		},
		[
			appWorkspacesRef,
			createScopedWorkspaceDispatch,
			takeOverTerminals,
			startTerminals,
		],
	);

	const sessionsOpened = useCallback(async (workspaceId: string) => {
		await Promise.allSettled(
			[...openingsRef.current].map(
				([key, opening]) => JSON.parse(key)[0] === workspaceId && opening,
			),
		);
	}, []);

	// Whichever way a session comes on the screen. Before the paint: opening it
	// replaces its content, so nothing may be typed into it until then.
	useLayoutEffect(() => {
		const { activeWorkspaceId, workspacesById } = appWorkspaces;
		if (!activeWorkspaceId) return;
		const state = workspacesById[activeWorkspaceId]?.workspaceState;
		const shownId = state?.selectedWorktreeId;
		if (shownId && pendingSessionOf(state, shownId)) {
			void openSavedSession(activeWorkspaceId, shownId);
		}
	}, [appWorkspaces, openSavedSession]);

	/**
	 * Registers the workspace of an opened repository without showing it, with
	 * its sessions as they were saved in `original`, and resolves to what it has
	 * restored. All of them stay pending: a terminal starts when its session
	 * comes on the screen. `entry` is its place in the sidebar, if it has one.
	 */
	const registerOpened = useCallback(
		async (
			opened: OpenedRepository,
			original: WorkspaceSnapshot | null | undefined,
			entry: AppWorkspace | undefined,
		): Promise<Restored> => {
			const { workspaceId, repository, worktrees } = opened;
			const { state, snapshot } = await restoreInto(
				opened,
				original && {
					...original,
					// If the root has gone ahead, the ids are still those of this folder.
					repositoryPath: entry?.sessionsRoot ?? original.repositoryPath,
				},
				!entry || entry.workspaceId === workspaceId,
			);

			// Loaded by other means during the awaits up to here: it may have been
			// used since, and the saved snapshot would undo that.
			if (getWorkspaceStateById(workspaceId)) return undefined;
			const { workspacesById } = appWorkspacesRef.current;
			if (entry && !workspacesById[entry.workspaceId]) return undefined;

			dispatchAppWorkspaces({
				type: "workspace/register",
				workspace: {
					workspaceId,
					repository,
					worktrees,
					workspaceState: state,
					persistedSnapshot: entry?.persistedSnapshot ?? null,
					hydrationState: "inactiveLive",
					loadError: null,
				},
			});
			if (entry && entry.workspaceId !== workspaceId) {
				// Removing the selected one would show a third workspace instead.
				if (appWorkspacesRef.current.activeWorkspaceId === entry.workspaceId) {
					dispatchAppWorkspaces({ type: "workspace/select", workspaceId });
				}
				dispatchAppWorkspaces({
					type: "workspace/remove",
					workspaceId: entry.workspaceId,
				});
			}
			return snapshot;
		},
		[appWorkspacesRef, dispatchAppWorkspaces, getWorkspaceStateById],
	);

	// Every opening goes through here.
	const [roots] = useState(() =>
		createWorkspaceRoots({
			openRepository: (path) => workspace.openRepository(path),
			entryOf: (id) => appWorkspacesRef.current.workspacesById[id],
			setRoot: (workspaceId, repository) =>
				dispatchAppWorkspaces({
					type: "workspace/setRoot",
					workspaceId,
					repository,
				}),
		}),
	);

	// Why a workspace cannot follow its folder at present. This lasts, so it is
	// said once and not with every refresh.
	const blockedRef = useRef(new Map<string, string>());

	const block = useCallback(
		(workspaceId: string, message: string) => {
			if (blockedRef.current.get(workspaceId) !== message) {
				blockedRef.current.set(workspaceId, message);
				setRestoreWarning(message);
			}
			return new Error(message);
		},
		[setRestoreWarning],
	);

	const unblock = useCallback(
		(workspaceId: string) => {
			const message = blockedRef.current.get(workspaceId);
			if (!message) return;
			blockedRef.current.delete(workspaceId);
			setRestoreWarning((shown) => (shown === message ? null : shown));
		},
		[setRestoreWarning],
	);

	useEffect(() => {
		for (const workspaceId of [...blockedRef.current.keys()]) {
			if (!appWorkspaces.workspacesById[workspaceId]) unblock(workspaceId);
		}
	}, [appWorkspaces, unblock]);

	const blockElsewhere = useCallback(
		({ workspaceId, repository }: AppWorkspace) =>
			block(
				workspaceId,
				`"${repository.rootPath}" now leads to another repository, so the sessions of the former one wait. Lead it back there, or add the folder of the former one itself.`,
			),
		[block],
	);

	// The loads that are running, by the workspace they were asked for. Each
	// restores the saved sessions, so whoever comes second waits for the first.
	const loadsRef = useRef(new Map<string, Promise<Loaded>>());

	const loadWorkspace = useCallback(
		(target: AppWorkspace): Promise<Loaded> => {
			const { workspaceId } = target;
			const running = loadsRef.current.get(workspaceId);
			if (running) return running;
			const known = knownRepository(target);
			const load = roots.openSaved(known, async (opened) => {
				if (leadsElsewhere(known, opened.repository)) {
					throw blockElsewhere(target);
				}
				const worktrees = await repositoryClient.listWorktrees(
					opened.workspaceId,
				);
				const restored = await registerOpened(
					{ ...opened, worktrees },
					target.persistedSnapshot?.snapshot,
					target,
				);
				unblock(workspaceId);
				return { workspaceId: opened.workspaceId, restored };
			});
			const loading = load.finally(() => loadsRef.current.delete(workspaceId));
			loadsRef.current.set(workspaceId, loading);
			return loading;
		},
		[roots, registerOpened, blockElsewhere, unblock],
	);

	/** After something that the operator has loaded, not the background. */
	const noteLoaded = useCallback(
		(restored: Restored) => {
			if (restored) setSavedSnapshot(restored);
			else if (restored === null) resetDefaultShellEnsured();
		},
		[setSavedSnapshot, resetDefaultShellEnsured],
	);

	const requestRef = useRef(0);

	const beginRequest = useCallback(() => {
		const request = ++requestRef.current;
		return () => request === requestRef.current;
	}, []);

	/**
	 * Shows a loaded workspace, once it is settled what happens to unsaved edits
	 * in what it replaces. Nothing is waited for after the answer, and `select`
	 * runs in the same step, so no other session of it comes on the screen.
	 */
	const showWorkspace = useCallback(
		async (workspaceId: string, select?: SelectStep): Promise<boolean> => {
			if (!appWorkspacesRef.current.workspacesById[workspaceId]) return false;
			select?.(workspaceId);
			const isShown =
				workspaceId === appWorkspacesRef.current.activeWorkspaceId;
			// Only awaited with an editor mounted: otherwise the click's updates
			// would no longer be rendered in one go.
			if ((select || !isShown) && hasInlineEditorsRegistered()) {
				const gate = await runInlineEditorDirtyGate();
				if (gate === "cancel") return false;
			}
			if (!appWorkspacesRef.current.workspacesById[workspaceId]) return false;
			select?.(workspaceId)();
			dispatchAppWorkspaces({ type: "workspace/select", workspaceId });
			return true;
		},
		[appWorkspacesRef, dispatchAppWorkspaces],
	);

	const activateWorkspace = useCallback(
		async (
			workspaceId: string,
			select?: SelectStep,
			prepare?: (workspaceId: string) => Promise<void>,
		): Promise<string | null> => {
			const isWanted = beginRequest();
			const target = appWorkspacesRef.current.workspacesById[workspaceId];
			if (!target) return null;
			let shownId = workspaceId;
			if (!target.workspaceState) {
				const loaded = await loadWorkspace(target);
				noteLoaded(loaded.restored);
				if (!isWanted()) return null;
				shownId = loaded.workspaceId;
			}
			if (prepare) {
				await prepare(shownId);
				if (!isWanted()) return null;
			}
			return (await showWorkspace(shownId, select)) ? shownId : null;
		},
		[appWorkspacesRef, beginRequest, loadWorkspace, noteLoaded, showWorkspace],
	);

	const hydrateWorkspace = useCallback(
		async (workspaceId: string): Promise<boolean> => {
			const entry = () => appWorkspacesRef.current.workspacesById[workspaceId];
			// A failure of a load that the operator has asked for is theirs to see.
			await loadsRef.current.get(workspaceId)?.catch(() => {});
			const target = entry();
			if (!target) return false;
			if (target.workspaceState) return true;

			try {
				const loaded = await loadWorkspace(target);
				return !!getWorkspaceStateById(loaded.workspaceId);
			} catch (err) {
				const current = entry();
				// Removed, or loaded by its path, meanwhile.
				if (!current || current.workspaceState) return !!current;
				dispatchAppWorkspaces({
					type: "workspace/register",
					workspace: {
						...current,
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
			getWorkspaceStateById,
			loadWorkspace,
		],
	);

	/**
	 * Takes a loaded workspace to the path that it is opened at now. The sessions
	 * of worktrees that have moved go there as they are, in one step, with their
	 * terminals running and with unsaved text in the open editor. One that git
	 * does not list there waits instead, and its terminals end. With unsaved text
	 * in it only the root goes: this throws, and the next refresh or add tries
	 * again. That goes on until git lists the worktree or the text is discarded,
	 * also if the folder has its former name again.
	 */
	const followTo = useCallback(
		async ({ workspaceId, repository, worktrees }: OpenedRepository) => {
			const entry = appWorkspacesRef.current.workspacesById[workspaceId];
			if (!entry?.workspaceState) return;
			const was = entry.workspaceState;
			const { selectedWorktreeId, sessionsByWorktreeId } = was;
			const movedIds = movedWorktreeIds(
				{
					openedAt: entry.sessionsRoot ?? folderOf(entry.repository),
					ids: knownRepository(entry).ids,
					selectedId: selectedWorktreeId,
				},
				folderOf(repository),
				worktrees,
			);
			const placeOf = (id: string) => movedIds[id] ?? id;
			const isListed = (id: string) =>
				worktrees.some((each) => each.id === placeOf(id));
			const isWaiting = (id: string) => movedIds[id] && !isListed(id);
			if (
				appWorkspacesRef.current.activeWorkspaceId === workspaceId &&
				selectedWorktreeId &&
				(movedIds[selectedWorktreeId] || entry.sessionsRoot) &&
				!isListed(selectedWorktreeId) &&
				hasDirtyInlineEditors()
			) {
				const shown = entry.worktrees.find(
					({ id }) => id === selectedWorktreeId,
				);
				const folder =
					worktrees.find(({ isMain }) => isMain)?.path ?? repository.rootPath;
				dispatchAppWorkspaces({
					type: "workspace/setRoot",
					workspaceId,
					repository,
				});
				throw block(
					workspaceId,
					`"${shown?.label}" has unsaved text, and git does not find that worktree in "${folder}". Discard the edit or, if the worktree's folder still exists, run git worktree repair "${placeOf(selectedWorktreeId)}" in "${folder}", then add the folder again.`,
				);
			}
			announceMovedWorktrees(movedIds);
			dispatchAppWorkspaces({
				type: "workspace/relocate",
				workspaceId,
				repository,
				worktrees,
				movedIds,
			});
			await Promise.all([
				rebaseReviewComments(movedIds),
				discardPanes(
					{ stopSession, removeSession },
					Object.keys(sessionsByWorktreeId)
						.filter(isWaiting)
						.flatMap((id) => panesOf(was, id)),
				),
			]);
		},
		[
			appWorkspacesRef,
			dispatchAppWorkspaces,
			stopSession,
			removeSession,
			block,
		],
	);

	/** Opens a workspace where its repository is now, and has it follow there. */
	const goAlong = useCallback(
		(entry: AppWorkspace) =>
			roots.openAgain(entry, async (opened) => {
				const { workspacesById } = appWorkspacesRef.current;
				const now = workspacesById[entry.workspaceId];
				// An add took it to another folder while this one was being opened.
				if (now?.repository.rootPath !== entry.repository.rootPath) return;
				const { workspaceId } = opened;
				if (workspaceId !== entry.workspaceId) throw blockElsewhere(entry);
				const worktrees = await repositoryClient.listWorktrees(workspaceId);
				await followTo({ ...opened, worktrees });
				unblock(workspaceId);
			}),
		[appWorkspacesRef, roots, followTo, blockElsewhere, unblock],
	);

	/**
	 * Sends those to their own folder whose root leads to another repository, which
	 * is added now. That does not wait for them: a folder may never answer. Those
	 * that cannot go stay as they are, and the banner says why.
	 */
	const makeWay = useCallback(
		({ workspaceId, repository }: RegisteredRepository) => {
			const { workspacesById } = appWorkspacesRef.current;
			for (const entry of Object.values(workspacesById)) {
				if (
					entry.workspaceId !== workspaceId &&
					entry.repository.rootPath === repository.rootPath &&
					leadsElsewhere(knownRepository(entry), repository)
				) {
					void goAlong(entry).catch(() => {});
				}
			}
		},
		[appWorkspacesRef, goAlong],
	);

	/** Loads, or takes along, the workspace of a folder. It is not shown yet. */
	const takeIn = useCallback(
		async ({ workspaceId, repository: added }: RegisteredRepository) => {
			makeWay({ workspaceId, repository: added });
			const worktrees = await repositoryClient.listWorktrees(workspaceId);
			const entryNow = () =>
				appWorkspacesRef.current.workspacesById[workspaceId];
			// A linked folder can go at any time, and the workspace would not open
			// any more. So only the main one replaces a root that still works.
			const was = entryNow();
			const kept =
				was && keepsRoot(was, added.rootPath, worktrees)
					? await roots.reopenRoot(was)
					: undefined;
			const repository = kept ?? added;
			const opened = { workspaceId, repository, worktrees };
			const entry = entryNow();
			const found =
				!entry && shouldReattachSnapshot(repository, savedSnapshot)
					? savedSnapshot
					: null;
			let restored: Restored;
			if (!entry?.workspaceState) {
				const saved = found ?? entry?.persistedSnapshot?.snapshot;
				restored = await registerOpened(opened, saved, entry);
				noteLoaded(restored);
			}
			await followTo(opened);
			unblock(workspaceId);
			const warning =
				found && restored ? recoveryWarning(opened, restored) : null;
			return { workspaceId, warning };
		},
		[
			appWorkspacesRef,
			roots,
			makeWay,
			savedSnapshot,
			registerOpened,
			noteLoaded,
			followTo,
			unblock,
		],
	);

	// The listings of `readWorktrees` are numbered as they begin. `answered` has
	// the newest one of each workspace that was answered.
	const listingsRef = useRef({ begun: 0, answered: new Map<string, number>() });

	const readWorktrees = useCallback(
		async (workspaceId: string) => {
			// Once is enough: the main session stays if another one has its new path.
			let followedTo: string | undefined;
			for (;;) {
				await roots.settled(workspaceId);
				const root = roots.rootOf(workspaceId);
				const { answered } = listingsRef.current;
				const listing = ++listingsRef.current.begun;
				let failure: unknown;
				const listed = await repositoryClient
					.listWorktrees(workspaceId)
					.catch((error) => void (failure = error));
				// It may be a listing of the folder before, or one without a worktree
				// that a newer listing has brought.
				const isOutdated = () =>
					root !== roots.rootOf(workspaceId) ||
					listing < (answered.get(workspaceId) ?? 0);
				if (isOutdated()) continue;
				const entry = appWorkspacesRef.current.workspacesById[workspaceId];
				const state = entry?.workspaceState;
				if (state) {
					const ids = entry.worktrees.map(({ id }) => id);
					const mainId = listed && movedMainId(ids, listed);
					const isElsewhere = listed
						? !!entry.sessionsRoot || (!!mainId && mainId !== followedTo)
						: knownRepository(entry).folders.length > 1;
					// The main process could not go back to a linked worktree that was
					// away: this is the listing of another folder.
					const isAway = root && root.rootPath !== entry.repository.rootPath;
					if (isElsewhere || isAway) {
						followedTo = mainId || undefined;
						await goAlong(entry);
						continue;
					}
				}
				if (!listed) throw failure;
				const worktrees = listed;
				const namedIds =
					state && unopenedWithoutWorktree(state, worktrees).length > 0
						? await repositoryClient.listWorktreeIds(workspaceId)
						: [];
				if (isOutdated()) continue;
				answered.set(workspaceId, listing);
				unblock(workspaceId);
				return { worktrees, namedIds };
			}
		},
		[appWorkspacesRef, roots, goAlong, unblock],
	);

	const handleLoadPath = useCallback(
		async (path: string) => {
			const hasJumped = watchJumps();
			const { workspaceId, warning } = await roots.openAdded(path, takeIn);
			const lasting: (string | null)[] = [...blockedRef.current.values()];
			setRestoreWarning(
				warning ?? ((shown) => (lasting.includes(shown) ? shown : null)),
			);
			// What was added is shown, also after a click on a row, but not over
			// what a jump has gone to since. That one may still be loading.
			if (!hasJumped()) {
				beginRequest();
				await showWorkspace(workspaceId);
			}
			setError(null);
			setStartupError(null);
			setWorkspacePickerOpen(false);
		},
		[
			roots,
			takeIn,
			beginRequest,
			showWorkspace,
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
				const { wts, restored } = await roots.openSaved(
					savedRepository(snapshot),
					async ({ workspaceId, repository }) => {
						const worktrees = await repositoryClient.listWorktrees(workspaceId);
						const { state, snapshot: restored } = await restoreInto(
							{ workspaceId, repository, worktrees },
							snapshot,
							false,
						);
						dispatchAppWorkspaces({
							type: "workspace/register",
							workspace: {
								workspaceId,
								repository,
								worktrees,
								workspaceState: state,
								persistedSnapshot: null,
								hydrationState: "active",
								loadError: null,
							},
						});
						dispatchAppWorkspaces({ type: "workspace/select", workspaceId });
						return { wts: worktrees, restored };
					},
				);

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
					// It is known only now, and a link above may have opened it.
					roots.letGo(saved);
				}

				setRestorePreference(nextPreference);
				setSavedSnapshot(snapshot);
				setStartupMode("ready");
				setError(null);
				setStartupError(null);

				const selectedWorktreeId = restored?.selectedWorktreeId;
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
			roots,
			dispatchAppWorkspaces,
			setRestorePreference,
			setSavedSnapshot,
			setStartupMode,
			setError,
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
		beginRequest,
		activateWorkspace,
		hydrateWorkspace,
		handleLoadPath,
		readWorktrees,
		restoreWorkspace,
		handleRestoreDecision,
		openSavedSession,
		sessionsOpened,
	};
}
