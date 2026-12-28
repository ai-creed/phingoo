import { useCallback } from "react";
import type { AppWorkspace } from "../../../shared/models/app-workspace";
import type { TerminalSession } from "../../../shared/models/terminal-session";
import { logRendererShellEvent } from "../../features/terminals/logic/shell-event-logger";
import { findWorkspaceForWorktree } from "../../features/workspace/logic/focus-target";
import { paneOfTerminal } from "../../features/workspace/logic/terminal-places";
import { logBindingChange } from "../logging/log-binding-change";
import { isModalOpen } from "../logic/open-modal";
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
	onSelected?: () => void;
};

type Picker = (workspace: AppWorkspace) => Choice;

const TERMINAL_GONE = "Its terminal is not there any more.";

function refuseUnderModal() {
	if (isModalOpen()) {
		throw new Error("A dialog or a menu is open in the main window.");
	}
}

export type SelectedPane = {
	workspaceId: string;
	worktreeId: string;
	processId: string;
};

/**
 * The selections reject when they cannot happen. What a caller does along with
 * one goes into `onSelected`, which runs in the same step and only if it happens:
 * by the time the promise resolves, the operator may have gone on.
 */
export type UseWorktreeSelection = {
	handleFocusWorktree: (worktreeId: string) => void;
	handleSelectWorktree: (worktreeId: string) => Promise<void>;
	handleSelectSidebarWorktree: (
		workspaceId: string,
		worktreeId: string,
	) => Promise<void>;
	handleSelectMainWorktree: (
		workspaceId: string,
		onSelected?: () => void,
	) => Promise<void>;
	handleSelectTerminal: (
		workspaceId: string,
		terminalSessionId: string,
		onSelected: (pane: SelectedPane) => void,
	) => Promise<void>;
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
 *   These two are the jump's, and reject while a dialog or a menu is open.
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
		(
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
			void openSavedSession(targetWorkspaceId, worktreeId, running);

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
		},
		[getWorkspaceStateById, createScopedWorkspaceDispatch, openSavedSession],
	);

	const selectIn = useCallback(
		async (
			workspaceId: string,
			/** Is asked anew at each step, and throws if there is nothing to select. */
			pick: Picker,
			prepare?: (workspaceId: string) => Promise<void>,
		): Promise<void> => {
			const { workspacesById: known } = appWorkspacesRef.current;
			if (!known[workspaceId]) {
				throw new Error("Its workspace is not open in this window.");
			}
			const select = (loadedId: string) => {
				const { activeWorkspaceId: previousId, workspacesById } =
					appWorkspacesRef.current;
				const { worktreeId, running, onSelected } = pick(
					workspacesById[loadedId],
				);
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
					if (!worktreeId) return;
					selectWorktree(worktreeId, loadedId, running);
					onSelected?.();
				};
			};
			await activateWorkspace(workspaceId, select, prepare);
		},
		[
			appWorkspacesRef,
			activeWorkspaceStateRef,
			activateWorkspace,
			selectWorktree,
		],
	);

	/**
	 * For a jump. It comes from another window, so unlike a click on a row also
	 * under a dialog or a menu, which would keep the focus and act on what is
	 * selected then.
	 */
	const jumpIn = useCallback(
		async (
			workspaceId: string,
			pick: Picker,
			prepare?: (workspaceId: string) => Promise<void>,
		): Promise<void> => {
			refuseUnderModal();
			const pickUncovered: Picker = (workspace) => {
				refuseUnderModal();
				return pick(workspace);
			};
			await selectIn(workspaceId, pickUncovered, prepare);
		},
		[selectIn],
	);

	const handleSelectSidebarWorktree = useCallback(
		(workspaceId: string, worktreeId: string) =>
			selectIn(workspaceId, () => ({ worktreeId })),
		[selectIn],
	);

	const handleSelectWorktree = useCallback(
		async (worktreeId: string) => {
			if (!activeWorkspaceId) return;
			await selectIn(activeWorkspaceId, () => ({ worktreeId }));
		},
		[activeWorkspaceId, selectIn],
	);

	const handleSelectMainWorktree = useCallback(
		(workspaceId: string, onSelected?: () => void) =>
			jumpIn(workspaceId, ({ worktrees }) => ({
				worktreeId: worktrees.find((entry) => entry.isMain)?.id,
				onSelected,
			})),
		[jumpIn],
	);

	const handleSelectTerminal = useCallback(
		(
			workspaceId: string,
			terminalSessionId: string,
			onSelected: (pane: SelectedPane) => void,
		) => {
			/** Not looked up if an open session shows the terminal. */
			let lookedUp: "failed" | (() => TerminalSession[]) | undefined;

			const pick: Picker = (workspace) => {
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
				const selected = {
					workspaceId: workspace.workspaceId,
					worktreeId,
					processId: pane.id,
				};
				return { worktreeId, running, onSelected: () => onSelected(selected) };
			};

			const lookUp = async (loadedId: string) => {
				const isShown = () => {
					const workspace = appWorkspacesRef.current.workspacesById[loadedId];
					return (
						workspace && paneOfTerminal(workspace, terminalSessionId)?.status
					);
				};
				// While a session is being opened, its panes name the terminals that
				// run only once those have been listed.
				if (!isShown()) await sessionsOpened(loadedId);
				if (isShown()) return;
				lookedUp = await listRunning(loadedId).catch(() => "failed" as const);
				// As the app starts, the session can have come on the screen meanwhile.
				await sessionsOpened(loadedId);
			};

			return jumpIn(workspaceId, pick, lookUp);
		},
		[appWorkspacesRef, sessionsOpened, listRunning, jumpIn],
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
