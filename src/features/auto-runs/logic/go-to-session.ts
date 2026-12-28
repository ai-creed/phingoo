import { notifyToast } from "../../ui/toast/ToastProvider";

export const jumpFailure = (reason: string) =>
	`Could not go to the session. ${reason}`;

/** If the main process finds no way to go, this window says so. */
export async function goToSession(runId: string): Promise<void> {
	const result = await window.phingoo?.autoRuns?.jump?.(runId);
	if (result && !result.ok) notifyToast(jumpFailure(result.message));
}
