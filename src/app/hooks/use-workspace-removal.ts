import { useCallback } from "react";
import {
	discardPanes,
	discardTerminal,
} from "../../features/terminals/logic/discard-terminal";
import {
	panesIn,
	runningTerminals,
	terminalsWithoutPane,
} from "../../features/workspace/logic/terminal-places";
import { agentPtys, terminals } from "../../lib/desktop-client";
import type { UseActiveWorkspace } from "./use-active-workspace";

type Options = Pick<
	UseActiveWorkspace,
	"appWorkspacesRef" | "dispatchAppWorkspaces"
> & {
	stopSession: (terminalSessionId: string) => Promise<void>;
	removeSession: (terminalSessionId: string) => void;
};

/**
 * Removes a workspace from the registry and stops its terminals. If one runs,
 * asks the user to confirm. The main process tells which: after a reload of the
 * window they also run without a pane, or behind a session that is not opened
 * yet, and one that such a session names can be from an earlier run of the app.
 */
export function useWorkspaceRemoval(options: Options): {
	handleRemoveWorkspace: (workspaceId: string) => Promise<void>;
} {
	const {
		appWorkspacesRef,
		dispatchAppWorkspaces,
		stopSession,
		removeSession,
	} = options;

	const handleRemoveWorkspace = useCallback(
		async (workspaceId: string) => {
			const entry = () => appWorkspacesRef.current.workspacesById[workspaceId];
			const listed = await terminals.list(workspaceId).catch(() => null);
			const asked = entry();
			if (!asked) return;
			const { length: running } = runningTerminals(asked, listed);
			if (running > 0) {
				const confirmed = window.confirm(
					`"${asked.repository.name}" has ${running} active terminal(s). Remove it and stop all running terminals?`,
				);
				if (!confirmed) return;
			}
			const removed = entry() ?? asked;
			const actions = { stopSession, removeSession };
			// Before the terminals stop, so that nobody starts another in a pane
			// that is going.
			dispatchAppWorkspaces({ type: "workspace/remove", workspaceId });
			// Exited sessions keep their terminal-registry entry until removal, so
			// release every session this workspace owns, not only the live ones.
			await Promise.all([
				discardPanes(actions, panesIn(removed)),
				...terminalsWithoutPane(removed, listed).map(({ id }) =>
					discardTerminal(actions, id),
				),
			]);
			// The renderer's publisher (use-agent-pty-publisher.ts) only diffs the
			// currently ACTIVE workspace's processSessionsById, so it can never
			// notice a removed workspace's catalog entries — publish the removes
			// here, for every process this workspace ever tracked.
			for (const p of Object.values(
				removed.workspaceState?.processSessionsById ?? {},
			)) {
				void agentPtys.remove(p.worktreeId, p.id).catch(() => {});
			}
		},
		[appWorkspacesRef, dispatchAppWorkspaces, stopSession, removeSession],
	);

	return { handleRemoveWorkspace };
}
