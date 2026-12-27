import {
	act,
	fireEvent,
	render,
	waitFor,
	within,
} from "@testing-library/react";
import { createElement, useEffect, useState, type ReactNode } from "react";
import { vi } from "vitest";
import {
	useActiveWorkspace,
	type UseActiveWorkspace,
} from "../../../src/app/hooks/use-active-workspace";
import { useAutoRunNavigation } from "../../../src/app/hooks/use-auto-run-navigation";
import { useProcessActions } from "../../../src/app/hooks/use-process-actions";
import { useRemoveWorktreePreview } from "../../../src/app/hooks/use-remove-worktree-preview";
import { useTerminalRuntime } from "../../../src/app/hooks/use-terminal-runtime";
import { useWorkspaceLifecycle } from "../../../src/app/hooks/use-workspace-lifecycle";
import { useWorkspaceRemoval } from "../../../src/app/hooks/use-workspace-removal";
import { useWorktreeActions } from "../../../src/app/hooks/use-worktree-actions";
import { useWorktreeInventory } from "../../../src/app/hooks/use-worktree-inventory";
import { useWorktreeSelection } from "../../../src/app/hooks/use-worktree-selection";
import { RunsView } from "../../../src/features/auto-runs/components/RunsView";
import { useAutoRunsState } from "../../../src/features/auto-runs/hooks/use-auto-runs-state";
import { ToastProvider } from "../../../src/features/ui/toast/ToastProvider";
import { installNoteBridgeReceiver } from "../../../src/features/workspace/logic/note-bridge-receiver";
import type { WorkspaceAction } from "../../../src/features/workspace/logic/workspace-state";
import type { AutoRunRow } from "../../../shared/contracts/auto-runs";
import type { AutoRun } from "../../../shared/models/auto-run";
import type {
	NoteBridgeReply,
	NoteBridgeRequest,
} from "../../../shared/contracts/note-bridge";
import type { AppWorkspace } from "../../../shared/models/app-workspace";
import type {
	PersistedSavedWorkspace,
	WorkspaceSnapshot,
} from "../../../shared/models/persisted-workspace-state";
import type { CreateWorktreePreview } from "../../../shared/models/worktree-lifecycle";
import { makeRun } from "../plugins/helpers/make-auto-run-json";
import {
	autoRunsApi,
	fromTerminal,
	pushJump,
	startAutoRunsMain,
} from "./auto-runs-main";
import { pictureOf } from "./changes-nothing";
import { backend } from "./fake-desktop";
import { nextSaved } from "./saved-workspace";
import { lifecycleOptions } from "./workspace-lifecycle-options";

vi.mock("../../../src/lib/desktop-client", async () => {
	const { desktopClient } = await import("./fake-desktop");
	return desktopClient;
});
vi.mock("xterm", () => import("../features/auto-runs/fake-xterm"));
vi.mock("../../../src/features/terminals/logic/terminal-registry", () => ({
	terminalRegistry: { start() {}, release() {}, write() {} },
}));

type Options = {
	rows?: AutoRunRow[];
	/** Rendered along with the hooks of the app, with the view that it returns. */
	useAlso?: (workspaces: UseActiveWorkspace) => ReactNode | void;
	/** Null until it is measured; a narrow one has no room for a split. */
	workAreaWidth?: number | null;
};

/** The runs tab with a run open, in a window with toasts. */
function Board({ runId }: { runId: string }) {
	const state = useAutoRunsState();
	return createElement(
		ToastProvider,
		null,
		createElement(RunsView, { host: "overlay", state, initialRunId: runId }),
	);
}

/**
 * The hooks that own workspaces, sessions and terminals, wired as App does it,
 * on top of `backend`. The first of `entries` is on the screen.
 */
export function renderApp(
	entries: AppWorkspace[],
	{ rows = [], useAlso, workAreaWidth = null }: Options = {},
) {
	const openedRuns: string[] = [];
	const jumped: string[] = [];
	const failures: string[] = [];
	const questions: string[] = [];
	(window as unknown as { phingoo: unknown }).phingoo = {
		autoRuns: {
			...autoRunsApi,
			openRun: async (runId: string) => {
				openedRuns.push(runId);
				return { target: "window" };
			},
		},
	};

	const useApp = () => {
		const workspaces = useActiveWorkspace();
		const { activeWorkspaceId, worktrees, workspaceState } = workspaces;
		const terminals = useTerminalRuntime({
			...workspaces,
			getVisibleProcessIds: () => [],
			getActiveWorktreeId: () => null,
		});
		const processes = useProcessActions({
			...workspaces,
			...terminals,
			workspaceId: activeWorkspaceId,
			worktree:
				worktrees.find(({ id }) => id === workspaceState.selectedWorktreeId) ??
				null,
			outputPreviewBuffersRef: { current: new Map() },
		});
		const [savedSnapshot, setSavedSnapshot] =
			useState<WorkspaceSnapshot | null>(null);
		const [banner, setRestoreWarning] = useState<string | null>(null);
		const [startupError, setStartupError] = useState<string | null>(null);
		const lifecycle = useWorkspaceLifecycle(
			lifecycleOptions({
				...workspaces,
				...terminals,
				savedSnapshot,
				setSavedSnapshot,
				setRestoreWarning,
				setStartupError,
			}),
		);
		const selection = useWorktreeSelection({
			...workspaces,
			...lifecycle,
			...terminals,
		});
		const refresh = useWorktreeInventory({
			...workspaces,
			...lifecycle,
			...terminals,
		});
		const removal = useWorkspaceRemoval({ ...workspaces, ...terminals });
		const [form, fill] = useState({
			name: "",
			title: "",
			created: null as CreateWorktreePreview | null,
		});
		const [removeTargetId, setRemoveTargetId] = useState<string | null>(null);
		const removePreview = useRemoveWorktreePreview({
			open: removeTargetId !== null,
			worktreeId: removeTargetId,
			workspaceId: activeWorkspaceId,
			workspaceState,
		});
		const worktreeActions = useWorktreeActions({
			...workspaces,
			...terminals,
			workspaceId: activeWorkspaceId,
			createPreview: form.created,
			createName: form.name,
			createBaseBranch: null,
			createSessionTitle: form.title,
			setCreateBusy: () => {},
			setCreateDialogOpen: () => {},
			setCreateName: () => {},
			setCreateSessionTitle: () => {},
			setCreatePreview: () => {},
			setCreateError: (message) => void (message && failures.push(message)),
			removePreview: removePreview.preview,
			setRemoveBusy: () => {},
			setRemoveDialogOpen: () => {},
			setRemoveTargetId,
			setRemovePreview: removePreview.setPreview,
			setRemoveError: removePreview.setError,
			forgetDefaultShellEnsuredForWorktree: () => {},
			refreshWorktreeInventory: refresh,
		});
		const navigation = useAutoRunNavigation({
			rows,
			whisperStates: new Map(),
			getWorkspaceStateById: workspaces.getWorkspaceStateById,
			selectWorktree: selection.handleSelectSidebarWorktree,
			selectMainWorktree: selection.handleSelectMainWorktree,
			selectTerminal: selection.handleSelectTerminal,
			dispatchTo: workspaces.createScopedWorkspaceDispatch,
			workAreaWidth,
			requestTerminalFocus: (id) => void jumped.push(`focus ${id}`),
			openRunInOverlay: () => {},
			closeInsights: () => void jumped.push("close the board"),
			showError: (message) => void failures.push(message),
		});
		return {
			view: useAlso?.(workspaces),
			banner,
			setRestoreWarning,
			startupError,
			workspaces,
			processes,
			lifecycle,
			selection,
			refresh,
			removal,
			removePreview,
			setRemoveTargetId,
			fill,
			worktreeActions,
			navigation,
		};
	};
	let rendered: ReturnType<typeof useApp>;
	const { unmount } = render(
		createElement(function App() {
			const app = useApp();
			useEffect(() => {
				rendered = app;
			});
			return app.view || null;
		}),
	);
	const now = () => rendered;

	/** Rendered right after the events, like clicks, and then as they go on. */
	const does = async (...events: (() => unknown)[]) => {
		act(() => {
			for (const event of events) {
				// The app shows what fails; a test looks at what is left.
				void Promise.resolve(event()).catch((error: Error) =>
					failures.push(error.message),
				);
			}
		});
		do {
			await act(() => new Promise<void>((resolve) => setImmediate(resolve)));
		} while (backend.working > 0);
	};
	act(() => {
		for (const workspace of entries) {
			now().workspaces.dispatchAppWorkspaces({
				type: "workspace/register",
				workspace,
			});
		}
	});

	const entry = (workspaceId: string) =>
		now().workspaces.appWorkspaces.workspacesById[workspaceId];
	const state = (workspaceId: string) =>
		now().workspaces.getWorkspaceStateById(workspaceId);
	const session = (workspaceId: string, worktreeId: string) =>
		state(workspaceId)?.sessionsByWorktreeId[worktreeId];
	const processes = (workspaceId: string) =>
		Object.values(state(workspaceId)?.processSessionsById ?? {});
	const dispatch = (workspaceId: string, action: WorkspaceAction) =>
		does(() =>
			now().workspaces.createScopedWorkspaceDispatch(workspaceId)(action),
		);

	/** The dialog's button is off until the dialog says what will be removed. */
	const confirmRemoval = async () => {
		if (!now().removePreview.preview) throw new Error("the button is off");
		await does(() => now().worktreeActions.handleConfirmRemoveWorktree());
	};

	/** The board with a run open that belongs to no workspace. */
	const openBoard = async (
		over: Partial<AutoRun>,
		options?: Parameters<typeof startAutoRunsMain>[1],
	) => {
		const run = makeRun({ supervisor: null, startedBy: null, ...over });
		const main = startAutoRunsMain([run], options);
		const { container } = render(createElement(Board, { runId: run.id }));
		// A dialog hides the rest of its window, but in the app not the board's.
		const button = () =>
			within(container).getByRole("button", { name: /^go to /, hidden: true });
		// The service resolves the paths of the run, on the real file system.
		await waitFor(button);
		return {
			main,
			press: (times = 1) =>
				does(...Array(times).fill(() => fireEvent.click(button()))),
			/** What the board itself says of a press. */
			said: () => within(container).queryByText(/^Could not go/)?.textContent,
		};
	};

	return {
		does,
		dispatch,
		unmount,
		openBoard,
		openedRuns,
		/** What the jumps did at their end, in that order. */
		jumped,
		/** The messages of all that has failed. */
		failures,
		/** The message at the top of the window. */
		banner: () => now().banner,
		dismissBanner: () => does(() => now().setRestoreWarning(null)),
		startupError: () => now().startupError,

		/** The app starts and restores what was saved. */
		restore: (
			{ snapshot }: PersistedSavedWorkspace,
			others: PersistedSavedWorkspace[] = [],
		) =>
			does(() =>
				now().lifecycle.restoreWorkspace(snapshot, "alwaysRestore", others),
			),
		hydrate: (workspaceId: string) =>
			does(() => now().lifecycle.hydrateWorkspace(workspaceId)),
		header: (workspaceId: string) =>
			does(() => now().lifecycle.activateWorkspace(workspaceId)),
		row: (workspaceId: string, worktreeId: string) =>
			does(() => now().navigation.selectRow(workspaceId, worktreeId)),
		jump: (workspaceId: string) =>
			does(() => pushJump({ kind: "workspace", workspaceId })),
		/** By the button of a run that the terminal supervises. */
		jumpToTerminal: async (terminalSessionId: string) => {
			const board = await openBoard({
				supervisor: fromTerminal(terminalSessionId),
			});
			await board.press();
		},
		/** To another session of the workspace on the screen. */
		shortcut: (worktreeId: string) =>
			does(() => now().selection.handleSelectWorktree(worktreeId)),
		voice: (worktreeId: string) =>
			does(() => now().selection.handleFocusWorktree(worktreeId)),
		add: (path: string) => does(() => now().lifecycle.handleLoadPath(path)),
		/** What the operator was asked before a removal. */
		questions,
		remove: (workspaceId: string, answer = true) =>
			does(() => {
				vi.spyOn(window, "confirm").mockImplementation((question) => {
					questions.push(question ?? "");
					return answer;
				});
				return now().removal.handleRemoveWorkspace(workspaceId);
			}),
		refresh: () => does(() => now().refresh()),
		createWorktree: async (name: string, title = "") => {
			const created = {} as CreateWorktreePreview;
			await does(() =>
				now().fill((form) => ({ ...form, name, title, created })),
			);
			await does(() => now().worktreeActions.handleConfirmCreateWorktree());
		},
		/** Opens the dialog, which names what runs in the worktree. */
		askToRemoveWorktree: (worktreeId: string | null) =>
			does(() => now().setRemoveTargetId(worktreeId)),
		namedInDialog: () => now().removePreview.runningLabels,
		confirmRemoval,
		removeWorktree: async (worktreeId: string) => {
			await does(() => now().setRemoveTargetId(worktreeId));
			await confirmRemoval();
		},
		/** In a workspace on the screen, by other means than its row. */
		select: (workspaceId: string, worktreeId: string) =>
			dispatch(workspaceId, { type: "session/selectWorktree", worktreeId }),
		type: (workspaceId: string, worktreeId: string, note: string) =>
			dispatch(workspaceId, { type: "session/setNote", worktreeId, note }),
		rename: (workspaceId: string, worktreeId: string, title: string) =>
			dispatch(workspaceId, { type: "session/setTitle", worktreeId, title }),
		/** As an agent does it, by the worktree; resolves to what it is told. */
		askForNote: async (worktreeId: string, append?: string) => {
			const replies: NoteBridgeReply[] = [];
			await does(() => {
				let handle: (request: NoteBridgeRequest) => void = () => {};
				const stop = installNoteBridgeReceiver({
					workspaces: {
						forEach: (cb) => {
							const { workspaceOrder } =
								now().workspaces.appWorkspacesRef.current;
							for (const id of workspaceOrder) {
								const each = state(id);
								if (each) cb(id, each);
							}
						},
					},
					dispatchTo: (workspaceId, action) =>
						now().workspaces.createScopedWorkspaceDispatch(workspaceId)(action),
					api: {
						onRequest: (cb) => {
							handle = cb;
							return () => {};
						},
						sendReply: (reply) => void replies.push(reply),
						sendReady: () => {},
						sendGoodbye: () => {},
					},
				});
				handle(
					append === undefined
						? { id: "1", op: "read", worktreeId }
						: { id: "1", op: "append", worktreeId, title: "T", body: append },
				);
				stop();
			});
			return replies[0];
		},
		/** Of the terminals, as the last render hands them out. */
		actions: () => now().processes,
		addShell: () => does(() => now().processes.handleAddAdHoc()),
		restart: (processId: string) =>
			does(() => now().processes.handleRestartProcess(processId)),
		close: (processId: string) =>
			does(() => now().processes.handleCloseProcess(processId)),
		/** Lets the call that has waited longest go on, or the one at `index`. */
		release: (index = 0) => does(backend.held.splice(index, 1)[0].go),

		active: () => now().workspaces.appWorkspaces.activeWorkspaceId,
		/** With what was started and typed, and what the jumps did. */
		picture: () => ({
			...pictureOf(now().workspaces.appWorkspaces),
			created: [...backend.created],
			sent: [...backend.sent],
			jumped: [...jumped],
		}),
		entry,
		state,
		session,
		saved: (workspaceId: string, worktreeId: string) =>
			nextSaved(entry(workspaceId), worktreeId),
		processes,
		/** The terminal in each pane of a session. */
		panes: (workspaceId: string, worktreeId: string) =>
			(session(workspaceId, worktreeId)?.processSessionIds ?? []).map(
				(id) => state(workspaceId)?.processSessionsById[id]?.terminalSessionId,
			),
		/** Terminals that run and that no pane shows. */
		hidden: () => {
			const shown = Object.keys(
				now().workspaces.appWorkspaces.workspacesById,
			).flatMap((id) => processes(id).map((each) => each.terminalSessionId));
			return [...backend.running.keys()].filter((id) => !shown.includes(id));
		},
	};
}
