import type { ProcessSession } from "../../../../shared/models/process-session";
import type { UseTerminalSessionResult } from "../hooks/use-terminal-session";
import { claimPane } from "./pane-claims";

type Actions = Pick<UseTerminalSessionResult, "stopSession" | "removeSession">;

/** Stops a terminal that has no pane, or none any more, as far as it can be. */
export async function discardTerminal(
	{ stopSession, removeSession }: Actions,
	terminalSessionId: string,
): Promise<void> {
	try {
		await stopSession(terminalSessionId);
	} catch {
		// It may be gone already.
	}
	removeSession(terminalSessionId);
}

/** Ends panes that have gone from their workspace, whoever still works on one. */
export async function discardPanes(
	actions: Actions,
	panes: Pick<ProcessSession, "id" | "terminalSessionId">[],
): Promise<void> {
	for (const { id } of panes) claimPane(id);
	await Promise.all(
		panes.map(
			({ terminalSessionId }) =>
				terminalSessionId && discardTerminal(actions, terminalSessionId),
		),
	);
}
