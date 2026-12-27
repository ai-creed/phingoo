import { useEffect, useMemo, useState } from "react";
import type { TerminalSession } from "../../../shared/models/terminal-session";
import type { RemoveWorktreePreview } from "../../../shared/models/worktree-lifecycle";
import { runningTerminals } from "../../features/workspace/logic/terminal-places";
import type { WorkspaceState } from "../../features/workspace/logic/workspace-state";
import {
	repository as repositoryClient,
	terminals,
} from "../../lib/desktop-client";

type Options = {
	open: boolean;
	worktreeId: string | null;
	workspaceId: string | null;
	workspaceState: WorkspaceState;
};

export type RemoveWorktreePreviewState = {
	preview: RemoveWorktreePreview | null;
	/** Of the terminals that run in the worktree. */
	runningLabels: string[];
	error: string | null;
	setPreview: (next: RemoveWorktreePreview | null) => void;
	setError: (next: string | null) => void;
};

/**
 * Load a `RemoveWorktreePreview` while the remove-worktree dialog is open
 * and a target worktree is selected. Resets cleanly when the dialog closes.
 */
export function useRemoveWorktreePreview(
	options: Options,
): RemoveWorktreePreviewState {
	const { open, worktreeId, workspaceId, workspaceState } = options;
	const [preview, setPreview] = useState<RemoveWorktreePreview | null>(null);
	const [listed, setListed] = useState<TerminalSession[] | null>(null);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		if (!open || !worktreeId || !workspaceId) {
			setPreview(null);
			setError(null);
			return;
		}
		let cancelled = false;
		Promise.all([
			repositoryClient.previewRemoveWorktree(workspaceId, worktreeId),
			terminals.list(workspaceId).catch(() => null),
		])
			.then(([next, live]) => {
				if (cancelled) return;
				setPreview(next);
				setListed(live);
				setError(null);
			})
			.catch((err) => {
				if (cancelled) return;
				setPreview(null);
				setError(err instanceof Error ? err.message : String(err));
			});
		return () => {
			cancelled = true;
		};
	}, [open, worktreeId, workspaceId]);

	const runningLabels = useMemo(
		() =>
			runningTerminals({ workspaceState }, listed)
				.filter((terminal) => terminal.worktreeId === worktreeId)
				.map(({ label }) => label),
		[workspaceState, listed, worktreeId],
	);

	return { preview, runningLabels, error, setPreview, setError };
}
