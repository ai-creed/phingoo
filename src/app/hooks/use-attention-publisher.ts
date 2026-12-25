import { useEffect, useRef } from "react";
import { attention } from "../../lib/attention-client";
import { buildAttentionContext } from "../../features/terminals/logic/attention-context";
import type { WorkspaceState } from "../../features/workspace/logic/workspace-state";

type Options = Omit<
	Parameters<typeof buildAttentionContext>[0],
	"workspaceId" | "resync" | "processSessionsById"
> & {
	workspaceState: WorkspaceState;
	workspaceId: string | null;
};

/**
 * Publishes the active workspace's attention context to the main-process
 * detector whenever it changes (one-way, fire-and-forget): which terminal
 * sessions are running agents, which sessions are on screen, and which
 * worktrees a workflow currently speaks for.
 *
 * Like `useAgentPtyPublisher`, the snapshot is scoped to the ACTIVE workspace
 * and main treats it as authoritative for that workspace only, so agents of a
 * workspace that is not in view stay watched. The first publish of each workspace
 * after mount carries `resync: true` so a reloaded renderer gets the current verdicts
 * replayed.
 */
export function useAttentionPublisher(options: Options): void {
	const {
		workspaceState,
		workspaceId,
		visibleProcessIds,
		whisperStates,
		worktrees,
	} = options;
	const lastPublishedRef = useRef<string | null>(null);
	const resyncedRef = useRef<Set<string>>(new Set());

	useEffect(() => {
		if (!workspaceId) return;
		const context = buildAttentionContext({
			workspaceId,
			resync: false,
			processSessionsById: workspaceState.processSessionsById,
			visibleProcessIds,
			whisperStates,
			worktrees,
		});
		const serialized = JSON.stringify(context);
		if (serialized === lastPublishedRef.current) return;
		lastPublishedRef.current = serialized;
		const resync = !resyncedRef.current.has(workspaceId);
		resyncedRef.current.add(workspaceId);
		attention.syncContext(resync ? { ...context, resync: true } : context);
	}, [
		workspaceState.processSessionsById,
		workspaceId,
		visibleProcessIds,
		whisperStates,
		worktrees,
	]);
}
