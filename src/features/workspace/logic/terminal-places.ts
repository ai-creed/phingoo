import type { AppWorkspace } from "../../../../shared/models/app-workspace";
import type { ProcessSession } from "../../../../shared/models/process-session";
import type { TerminalSession } from "../../../../shared/models/terminal-session";

type Pane = Pick<
	ProcessSession,
	"id" | "worktreeId" | "terminalSessionId" | "label"
> &
	Partial<Pick<ProcessSession, "status">>;

type Panes = Pick<AppWorkspace, "workspaceState"> &
	Partial<Pick<AppWorkspace, "persistedSnapshot">>;

/**
 * Every pane of a workspace, floating shells included. Those of a session that
 * is not opened yet are only named by the saved one, without a status.
 */
export function panesIn({ workspaceState, persistedSnapshot }: Panes): Pane[] {
	const unopened =
		workspaceState?.pendingRestoreSessions ??
		persistedSnapshot?.snapshot.worktreeSessions ??
		[];
	return [
		...Object.values(workspaceState?.processSessionsById ?? {}),
		...unopened.flatMap(({ worktreeId, processSessions }) =>
			processSessions.map((process) => ({ ...process, worktreeId })),
		),
	];
}

/** Of those that run, the ones without a pane: a floating shell after a reload. */
export function terminalsWithoutPane<T extends Pick<TerminalSession, "id">>(
	workspace: Panes,
	listed: T[] | null,
): T[] {
	const named = new Set(
		panesIn(workspace).map(({ terminalSessionId }) => terminalSessionId),
	);
	return (listed ?? []).filter(({ id }) => !named.has(id));
}

/**
 * What runs in a workspace, for a question before it is stopped. The main
 * process has `listed` its terminals. If it could not, every one counts that a
 * pane names and that is not known to have ended.
 */
export function runningTerminals(
	workspace: Panes,
	listed: TerminalSession[] | null,
): Pick<Pane, "worktreeId" | "label">[] {
	const isRunning = ({ terminalSessionId, status }: Pane) =>
		!!terminalSessionId &&
		(status === "running" ||
			(listed
				? listed.some(({ id }) => id === terminalSessionId)
				: status !== "exited"));
	return [
		...panesIn(workspace).filter(isRunning),
		...terminalsWithoutPane(workspace, listed).map(({ worktreeId }) => ({
			worktreeId,
			label: "terminal",
		})),
	];
}

/**
 * The worktree that a terminal belongs to. The main process knows only the path
 * it was started in, and its pane moves along with a folder.
 */
export function worktreeOfTerminal(
	workspace: Panes,
	{ id, worktreeId }: Pick<TerminalSession, "id" | "worktreeId">,
): string {
	const pane = panesIn(workspace).find((each) => each.terminalSessionId === id);
	return pane?.worktreeId ?? worktreeId;
}
