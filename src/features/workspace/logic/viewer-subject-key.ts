import type { WorktreeSession } from "../../../../shared/models/worktree-session";

/**
 * Identifies what the viewer is showing. An async open compares the key from
 * before and after its wait to learn whether the user chose something else.
 */
export function viewerSubjectKey(session: WorktreeSession | undefined): string {
	if (!session) return "";
	return [
		session.viewerOpen,
		session.reviewMode,
		session.selectedFilePath,
		session.selectedChangedFilePath,
		session.selectedCommitSha,
		session.selectedCommitFilePath,
	].join("\u0000");
}
