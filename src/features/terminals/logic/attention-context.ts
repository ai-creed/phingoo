import type { AttentionSyncContext } from "../../../../shared/contracts/events";
import type { ProcessSession } from "../../../../shared/models/process-session";

// Builds what the renderer publishes to the main-process attention detector:
// which terminal sessions are running agents, what is on screen, and where a
// multi-agent workflow currently owns the "needs you" verdict. Ids only —
// main resolves paths itself (AGENTS.md IPC trust boundary).

type WorkflowLensLike = {
	daemonAlive: boolean;
	workflow: { status: string } | null;
};

/**
 * Same rule the sidebar uses (2026-07-05 suppression spec §4): a whisper
 * workflow that is running, or paused with a live daemon, is the sole verdict
 * authority for its worktree.
 */
export function isWorkflowSuppressing(
	lens: WorkflowLensLike | null | undefined,
): boolean {
	return (
		lens != null &&
		lens.daemonAlive &&
		lens.workflow != null &&
		(lens.workflow.status === "running" || lens.workflow.status === "paused")
	);
}

export function buildAttentionContext(input: {
	workspaceId: string;
	resync: boolean;
	processSessionsById: Record<string, ProcessSession>;
	visibleProcessIds: readonly string[];
	whisperStates: ReadonlyMap<string, WorkflowLensLike>;
	worktrees: ReadonlyArray<{ id: string; branchName: string; label: string }>;
}): AttentionSyncContext {
	const agents: AttentionSyncContext["agents"] = [];
	for (const process of Object.values(input.processSessionsById)) {
		if (
			!process.agentDetected ||
			process.status !== "running" ||
			!process.terminalSessionId
		) {
			continue;
		}
		agents.push({
			terminalSessionId: process.terminalSessionId,
			worktreeId: process.worktreeId,
			command: process.command,
			label: process.label,
			provider: process.provider,
		});
	}
	agents.sort((a, b) => a.terminalSessionId.localeCompare(b.terminalSessionId));

	const visibleTerminalSessionIds: string[] = [];
	for (const id of input.visibleProcessIds) {
		const sessionId = input.processSessionsById[id]?.terminalSessionId;
		if (sessionId) visibleTerminalSessionIds.push(sessionId);
	}

	const suppressedWorktreeIds: string[] = [];
	for (const [worktreeId, lens] of input.whisperStates) {
		if (isWorkflowSuppressing(lens)) suppressedWorktreeIds.push(worktreeId);
	}
	suppressedWorktreeIds.sort();

	const worktreeLabels: Record<string, string> = {};
	for (const worktree of input.worktrees) {
		worktreeLabels[worktree.id] = worktree.branchName || worktree.label;
	}

	return {
		workspaceId: input.workspaceId,
		resync: input.resync,
		agents,
		visibleTerminalSessionIds,
		suppressedWorktreeIds,
		worktreeLabels,
	};
}
