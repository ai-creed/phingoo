import type {
	AutoRunRow,
	AutoRunsState,
} from "../../../../shared/contracts/auto-runs";
import type { SessionSidebarWorkspace } from "../../workspace/components/SessionSidebar";
import type { DisplayedAttentionSnapshot } from "../../workspace/logic/resolution-emitter";
import { rollupWorkspaceAttention } from "../../workspace/logic/sidebar-shell-summary";
import type { WorktreeSession } from "../../../../shared/models/worktree-session";
import { healthOf, isLive } from "./health";

export function sidebarRunsOf(state: AutoRunsState): AutoRunRow[] {
	if (state.kind === "ready") return state.runs;
	if (state.kind === "error") return state.sidebarRuns;
	return [];
}

/** Of two runs on one worktree: the live one, else the newer. */
function preferred(held: AutoRunRow | undefined, next: AutoRunRow): AutoRunRow {
	if (!held) return next;
	if (isLive(held.run) !== isLive(next.run)) {
		return isLive(next.run) ? next : held;
	}
	return Date.parse(next.run.createdAt) > Date.parse(held.run.createdAt)
		? next
		: held;
}

export function runOfWorktree(
	rows: AutoRunRow[],
	workspaceId: string,
	worktreeId: string,
): AutoRunRow | null {
	const own = rows.filter(
		(row) =>
			row.workspace?.workspaceId === workspaceId &&
			row.workspace.worktreeId === worktreeId,
	);
	return own.reduce<AutoRunRow | undefined>(preferred, undefined) ?? null;
}

function without<T>(
	record: Record<string, T> | undefined,
	keys: string[],
): Record<string, T> | undefined {
	if (!record) return record;
	const next = { ...record };
	for (const key of keys) delete next[key];
	return next;
}

function markWorkspace(
	workspace: SessionSidebarWorkspace,
	rows: AutoRunRow[],
): SessionSidebarWorkspace {
	const byWorktree: Record<string, AutoRunRow> = {};
	const unplaced: AutoRunRow[] = [];
	for (const row of rows) {
		if (row.workspace?.workspaceId !== workspace.workspaceId) continue;
		const { worktreeId } = row.workspace;
		if (worktreeId === null) unplaced.push(row);
		else byWorktree[worktreeId] = preferred(byWorktree[worktreeId], row);
	}
	const markedIds = Object.keys(byWorktree);
	if (markedIds.length === 0 && unplaced.length === 0) return workspace;

	const attention = { ...workspace.attentionByWorktreeId };
	for (const id of markedIds) {
		attention[id] = healthOf(byWorktree[id].run).tier ?? "idle";
	}
	const runTier = rollupWorkspaceAttention(
		[...Object.values(byWorktree), ...unplaced].map(
			(row) => healthOf(row.run).tier ?? "idle",
		),
	);
	return {
		...workspace,
		autoRunByWorktreeId: byWorktree,
		runTier,
		attentionByWorktreeId: attention,
		attentionContextByWorktreeId: without(
			workspace.attentionContextByWorktreeId,
			markedIds,
		),
		workflowRowByWorktreeId: without(
			workspace.workflowRowByWorktreeId,
			markedIds,
		),
		collapsedSummary: {
			...workspace.collapsedSummary,
			attentionTier: rollupWorkspaceAttention([
				...Object.values(attention),
				runTier ?? "idle",
			]),
		},
	};
}

export function applyAutoRuns(
	workspaces: SessionSidebarWorkspace[],
	rows: AutoRunRow[],
): SessionSidebarWorkspace[] {
	if (rows.length === 0) return workspaces;
	return workspaces.map((workspace) => markWorkspace(workspace, rows));
}

/** Writes what a marked row shows over its entry in the displayed attention. */
export function describeAutoRunRows(
	snapshot: DisplayedAttentionSnapshot,
	workspaces: SessionSidebarWorkspace[],
): void {
	for (const workspace of workspaces) {
		for (const [worktreeId, row] of Object.entries(
			workspace.autoRunByWorktreeId ?? {},
		)) {
			if (!snapshot[worktreeId]) continue;
			const health = healthOf(row.run);
			snapshot[worktreeId] = {
				worktreeId,
				processId: null,
				provider: null,
				state: health.tier ?? "idle",
				source: "auto-run",
				summary: health.word,
			};
		}
	}
}

/** Exited tabs, floating shells and terminals still to be restored all count. */
export function worktreeHasTerminals(
	session:
		| Pick<WorktreeSession, "processSessionIds" | "floatingShellIds">
		| undefined,
	pending: { processSessions: unknown[] } | undefined,
): boolean {
	return (
		(session?.processSessionIds.length ?? 0) > 0 ||
		(session?.floatingShellIds.length ?? 0) > 0 ||
		(pending?.processSessions.length ?? 0) > 0
	);
}
