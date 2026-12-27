import { useCallback } from "react";
import type { AppWorkspace } from "../../../shared/models/app-workspace";
import type { TerminalSession } from "../../../shared/models/terminal-session";
import { logRendererShellEvent } from "../../features/terminals/logic/shell-event-logger";
import { findWorkspaceForWorktree } from "../../features/workspace/logic/focus-target";
import { paneOfTerminal } from "../../features/workspace/logic/terminal-places";
import { logBindingChange } from "../logging/log-binding-change";
import type { UseActiveWorkspace } from "./use-active-workspace";
import type { UseTerminalRuntime } from "./use-terminal-runtime";
import type { UseWorkspaceLifecycle } from "./use-workspace-lifecycle";

type Options = Pick<
	UseActiveWorkspace,
	| "activeWorkspaceId"
	| "appWorkspacesRef"
	| "dispatchAppWorkspaces"
	| "activeWorkspaceStateRef"
	| "getWorkspaceStateById"
	| "createScopedWorkspaceDispatch"
> &
	Pick<UseTerminalRuntime, "listRunning"> &
	Pick<
		UseWorkspaceLifecycle,
		"beginRequest" | "activateWorkspace" | "openSavedSession" | "sessionsOpened"
	>;

type Choice = {
	worktreeId: string | undefined;
	/** Taken over if the session is still to be opened, instead of a look-up. */
	running?: TerminalSession[];
};

export const TERMINAL_GONE = "Its terminal is not there any more.";

/**
 * The session that is on the screen, or null when the selection did not happen
 * or is over. Rejects when it cannot happen.
 */
export type Selection = Promise<{
	workspaceId: string;
	worktreeId: string;
} | null>;

export type UseWorktreeSelection = {
	handleFocusWorktree: (worktreeId: string) => void;
	handleSelectWorktree: (worktreeId: string) => Selection;
	handleSelectSidebarWorktree: (
		workspaceId: string,
		worktreeId: string,
	) => Selection;
	handleSelectMainWorktree: (workspaceId: string) => Selection;
	handleSelectTerminal: (
		workspaceId: string,
		terminalSessionId: string,
	) => Selection;
};

/**
 * Worktree-selection handlers. Five entry points:
 *
 * - `handleSelectSidebarWorktree` selects a worktree and shows its workspace,
 *   loading it first if need be, asks about unsaved edits, applies any pending
 *   session restore and emits binding-change telemetry.
 * - `handleSelectWorktree` does the same within the workspace on the screen.
 * - `handleSelectMainWorktree` does the same for a workspace's main worktree,
 *   which is only known once the workspace is loaded.
 * - `handleSelectTerminal` does the same for the worktree whose pane shows a
 *   terminal. Without a pane, or if it has ended and its session would open with
 *   another one in its place, it rejects before anything is shown.
 * - `handleFocusWorktree` is the voice assistant's: at once, without a question,
 *   and only in a workspace that is loaded.
 */
export function useWorktreeSelection(options: Options): UseWorktreeSelection {
	const {
		activeWorkspaceId,
		appWorkspacesRef,
		dispatchAppWorkspaces,
		activeWorkspaceStateRef,
		getWorkspaceStateById,
		createScopedWorkspaceDispatch,
		beginRequest,
		activateWorkspace,
		openSavedSession,
		sessionsOpened,
		listRunning,
	} = options;

	/** For a caller that has settled what happens to unsaved edits. */
	const selectWorktree = useCallback(
		async (
			worktreeId: string,
			targetWorkspaceId: string,
			running: TerminalSession[] | undefined,
		) => {
			const dispatch = createScopedWorkspaceDispatch(targetWorkspaceId);
			const previousWorktreeId =
				getWorkspaceStateById(targetWorkspaceId)?.selectedWorktreeId ?? null;
			void logRendererShellEvent({
				event: "worktree-select",
				windowId: null,
				reasonKind: "user_action",
				reason: "worktree_switch",
				data: {
					activeWorkspaceId: targetWorkspaceId,
					previousWorktreeId,
					nextWorktreeId: worktreeId,
				},
			});
			void logBindingChange({
				reasonKind: "user_action",
				reason: "worktree_switch",
				isExpected: true,
				expectedBecause: "user_explicit_worktree_select",
				previousBinding: {
					workspaceId: targetWorkspaceId,
					worktreeId: previousWorktreeId,
				},
				nextBinding: { workspaceId: targetWorkspaceId, worktreeId },
			});

			// The session is in the state from here on, its terminals follow.
			const reopened = openSavedSession(targetWorkspaceId, worktreeId, running);

			dispatch({ type: "session/selectWorktree", worktreeId });
			const session =
				getWorkspaceStateById(targetWorkspaceId)?.sessionsByWorktreeId[
					worktreeId
				];
			if (session?.activeProcessSessionId) {
				dispatch({
					type: "session/markProcessViewed",
					worktreeId,
					processId: session.activeProcessSessionId,
				});
				dispatch({
					type: "session/clearProcessAgentAttention",
					worktreeId,
					processId: session.activeProcessSessionId,
					sticky: false,
					clearedAt: Date.now(),
				});
			}
			if (session?.agentAttentionReasons?.mcp != null) {
				dispatch({
					type: "session/clearSessionAgentAttention",
					worktreeId,
				});
			}

			await reopened;
		},
		[getWorkspaceStateById, createScopedWorkspaceDispatch, openSavedSession],
	);

	const selectIn = useCallback(
		async (
			workspaceId: string,
			/** Is asked anew at each step, and throws if there is nothing to select. */
			pick: (workspace: AppWorkspace) => Choice,
			prepare?: (workspaceId: string) => Promise<void>,
		): Selection => {
			const { workspacesById: known } = appWorkspacesRef.current;
			if (!known[workspaceId]) {
				throw new Error("Its workspace is not open in this window.");
			}
			let selection: Promise<void> | undefined;
			const select = (loadedId: string) => {
				const { activeWorkspaceId: previousId, workspacesById } =
					appWorkspacesRef.current;
				const { worktreeId, running } = pick(workspacesById[loadedId]);
				return () => {
					if (loadedId !== previousId) {
						void logRendererShellEvent({
							event: "workspace-select",
							windowId: null,
							reasonKind: "user_action",
							reason: "workspace_switch",
							data: {
								activeWorkspaceId: previousId,
								nextWorkspaceId: loadedId,
							},
						});
						void logBindingChange({
							reasonKind: "user_action",
							reason: "workspace_switch",
							isExpected: true,
							expectedBecause: "user_explicit_workspace_select",
							previousBinding: {
								workspaceId: previousId,
								worktreeId: activeWorkspaceStateRef.current.selectedWorktreeId,
							},
							nextBinding: {
								workspaceId: loadedId,
								worktreeId: worktreeId ?? null,
							},
						});
					}
					if (worktreeId) {
						selection = selectWorktree(worktreeId, loadedId, running);
					}
				};
			};
			const shownId = await activateWorkspace(workspaceId, select, prepare);
			await selection;
			// That can take long. The operator may have moved on by now, or the
			// folder has moved.
			const { activeWorkspaceId: activeId, workspacesById } =
				appWorkspacesRef.current;
			if (!shownId || shownId !== activeId) return null;
			const { worktreeId } = pick(workspacesById[shownId]);
			const { selectedWorktreeId } = getWorkspaceStateById(shownId) ?? {};
			return worktreeId && worktreeId === selectedWorktreeId
				? { workspaceId: shownId, worktreeId }
				: null;
		},
		[
			appWorkspacesRef,
			activeWorkspaceStateRef,
			getWorkspaceStateById,
			activateWorkspace,
			selectWorktree,
		],
	);

	const handleSelectSidebarWorktree = useCallback(
		(workspaceId: string, worktreeId: string) =>
			selectIn(workspaceId, () => ({ worktreeId })),
		[selectIn],
	);

	const handleSelectWorktree = useCallback(
		async (worktreeId: string) =>
			activeWorkspaceId
				? selectIn(activeWorkspaceId, () => ({ worktreeId }))
				: null,
		[activeWorkspaceId, selectIn],
	);

	const handleSelectMainWorktree = useCallback(
		(workspaceId: string) =>
			selectIn(workspaceId, ({ worktrees }) => ({
				worktreeId: worktrees.find((entry) => entry.isMain)?.id,
			})),
		[selectIn],
	);

	const handleSelectTerminal = useCallback(
		(workspaceId: string, terminalSessionId: string) => {
			/** Not looked up if an open session shows the terminal. */
			let lookedUp: "failed" | (() => TerminalSession[]) | undefined;

			const pick = (workspace: AppWorkspace): Choice => {
				if (lookedUp === "failed") {
					throw new Error("The running terminals could not be listed.");
				}
				const running = lookedUp?.();
				const isRunning = running?.some(({ id }) => id === terminalSessionId);
				const pane = paneOfTerminal(workspace, terminalSessionId);
				if (!pane && isRunning) {
					throw new Error("Its terminal runs without a pane.");
				}
				if (!pane || (!pane.status && !isRunning)) {
					throw new Error(TERMINAL_GONE);
				}
				const { worktreeId } = pane;
				if (!workspace.worktrees.some(({ id }) => id === worktreeId)) {
					throw new Error("Its worktree is not there any more.");
				}
				return { worktreeId, running };
			};

			const lookUp = async (loadedId: string) => {
				const isShown = () => {
					const workspace = appWorkspacesRef.current.workspacesById[loadedId];
					return (
						workspace && paneOfTerminal(workspace, terminalSessionId)?.status
					);
				};
				// The panes of a session name no terminals while it is being opened.
				if (!isShown()) await sessionsOpened(loadedId);
				if (isShown()) return;
				lookedUp = await listRunning(loadedId).catch(() => "failed" as const);
				// As the app starts, the session can have come on the screen meanwhile.
				await sessionsOpened(loadedId);
			};

			return selectIn(workspaceId, pick, lookUp);
		},
		[appWorkspacesRef, sessionsOpened, listRunning, selectIn],
	);

	const handleFocusWorktree = useCallback(
		(worktreeId: string) => {
			const workspaceId = findWorkspaceForWorktree(
				appWorkspacesRef.current,
				worktreeId,
			);
			if (!workspaceId) return; // not a worktree we own — best-effort no-op
			beginRequest();
			if (workspaceId !== appWorkspacesRef.current.activeWorkspaceId) {
				dispatchAppWorkspaces({ type: "workspace/select", workspaceId });
			}
			createScopedWorkspaceDispatch(workspaceId)({
				type: "session/selectWorktree",
				worktreeId,
			});
		},
		[
			appWorkspacesRef,
			beginRequest,
			dispatchAppWorkspaces,
			createScopedWorkspaceDispatch,
		],
	);

	return {
		handleFocusWorktree,
		handleSelectWorktree,
		handleSelectSidebarWorktree,
		handleSelectMainWorktree,
		handleSelectTerminal,
	};
}
