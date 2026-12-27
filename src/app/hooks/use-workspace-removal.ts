import { useCallback } from "react";
import type { AppWorkspace } from "../../../shared/models/app-workspace";
import { discardPanes } from "../../features/terminals/logic/discard-terminal";
import { agentPtys } from "../../lib/desktop-client";
import type { UseActiveWorkspace } from "./use-active-workspace";

type Options = Pick<
	UseActiveWorkspace,
	"appWorkspacesRef" | "dispatchAppWorkspaces"
> & {
	stopSession: (terminalSessionId: string) => Promise<void>;
	removeSession: (terminalSessionId: string) => void;
};

const processesOf = (workspace: AppWorkspace | undefined) =>
	Object.values(workspace?.workspaceState?.processSessionsById ?? {});

/**
 * Removes a workspace from the registry and stops its terminals. If a pane shows
 * a live one, asks the user to confirm. A session that is not opened yet does
 * not count: the terminals it names may be from an earlier run of the app.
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
			const shown = appWorkspacesRef.current.workspacesById[workspaceId];
			const liveSessions = processesOf(shown).filter(
				(p) => p.status === "running" && p.terminalSessionId !== null,
			);
			if (liveSessions.length > 0) {
				const confirmed = window.confirm(
					`"${shown.repository.name}" has ${liveSessions.length} active terminal(s). Remove it and stop all running terminals?`,
				);
				if (!confirmed) return;
			}
			const ws = appWorkspacesRef.current.workspacesById[workspaceId];
			const processes = processesOf(ws);
			// After a reload of the window, the terminals of a session that is not
			// opened yet can still run, and only the saved one names them.
			const unopened =
				ws?.workspaceState?.pendingRestoreSessions ??
				ws?.persistedSnapshot?.snapshot.worktreeSessions ??
				[];
			// Before the terminals stop, so that nobody starts another in a pane
			// that is going.
			dispatchAppWorkspaces({ type: "workspace/remove", workspaceId });
			// Exited sessions keep their terminal-registry entry until removal, so
			// release every session this workspace owns, not only the live ones.
			await discardPanes({ stopSession, removeSession }, [
				...processes,
				...unopened.flatMap(({ processSessions }) => processSessions),
			]);
			// The renderer's publisher (use-agent-pty-publisher.ts) only diffs the
			// currently ACTIVE workspace's processSessionsById, so it can never
			// notice a removed workspace's catalog entries — publish the removes
			// here, for every process this workspace ever tracked.
			for (const p of processes) {
				void agentPtys.remove(p.worktreeId, p.id).catch(() => {});
			}
		},
		[appWorkspacesRef, dispatchAppWorkspaces, stopSession, removeSession],
	);

	return { handleRemoveWorkspace };
}
