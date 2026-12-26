import { useCallback, useRef, useState } from "react";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import type { PendingRestoreEntry } from "../../features/workspace/logic/workspace-persistence";

type PendingRestores = Record<string, PendingRestoreEntry>;

export type UsePendingRestores = {
	pendingRestoreSessions: PendingRestores;
	/** The same map, ahead of the render. */
	pendingRestoreSessionsRef: MutableRefObject<PendingRestores>;
	setPendingRestoreSessions: Dispatch<SetStateAction<PendingRestores>>;
};

/**
 * Owns the saved sessions that are not opened yet, keyed by worktree id. Every
 * load of a workspace replaces that workspace's entries, and opening a session
 * takes its entry out.
 *
 * Loading and opening overlap: a jump opens a session as soon as its own load
 * is done, before a render, while another load or a click may have changed the
 * map since that load began. The ref is updated with each write, so whoever
 * opens a session can tell whether it is still to be restored.
 */
export function usePendingRestores(): UsePendingRestores {
	const [pendingRestoreSessions, setRendered] = useState<PendingRestores>({});
	const pendingRestoreSessionsRef = useRef(pendingRestoreSessions);

	const setPendingRestoreSessions = useCallback(
		(action: SetStateAction<PendingRestores>) => {
			pendingRestoreSessionsRef.current =
				typeof action === "function"
					? action(pendingRestoreSessionsRef.current)
					: action;
			setRendered(pendingRestoreSessionsRef.current);
		},
		[],
	);

	return {
		pendingRestoreSessions,
		pendingRestoreSessionsRef,
		setPendingRestoreSessions,
	};
}
