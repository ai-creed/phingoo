import type { UseTerminalSessionResult } from "../hooks/use-terminal-session";

/** Stops a terminal that has no pane, or none any more, as far as it can be. */
export async function discardTerminal(
	{
		stopSession,
		removeSession,
	}: Pick<UseTerminalSessionResult, "stopSession" | "removeSession">,
	terminalSessionId: string,
): Promise<void> {
	try {
		await stopSession(terminalSessionId);
	} catch {
		// It may be gone already.
	}
	removeSession(terminalSessionId);
}
