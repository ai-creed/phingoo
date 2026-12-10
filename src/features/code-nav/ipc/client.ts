export type WorktreeRef = { workspaceId: string; worktreeId: string };

// The full `window.phingoo` surface is declared by src/lib/desktop-client.ts
// (or wherever PhingooDesktopApi is hung on Window). We just read codeNav here.

export const codeNavClient = {
	findDefinitions: (
		ref: WorktreeRef,
		args: {
			name: string;
			callerFile?: string;
			receiver?: string;
			preferSameFile?: boolean;
		},
	) => window.phingoo.codeNav.findDefinitions({ ...ref, ...args }),
	findCallers: (ref: WorktreeRef, args: { fnId: number }) =>
		window.phingoo.codeNav.findCallers({ ...ref, ...args }),
	findReferences: (ref: WorktreeRef, args: { fnId: number }) =>
		window.phingoo.codeNav.findReferences({ ...ref, ...args }),
	findCallees: (ref: WorktreeRef, args: { fnId: number }) =>
		window.phingoo.codeNav.findCallees({ ...ref, ...args }),
	searchSymbols: (ref: WorktreeRef, args: { query: string; limit?: number }) =>
		window.phingoo.codeNav.searchSymbols({ ...ref, ...args }),
	getFileImports: (ref: WorktreeRef, args: { file: string }) =>
		window.phingoo.codeNav.getFileImports({ ...ref, ...args }),
	getWorktreeStatus: (ref: WorktreeRef) =>
		window.phingoo.codeNav.getWorktreeStatus(ref),
	listFiles: (ref: WorktreeRef) => window.phingoo.codeNav.listFiles(ref),
	watchWorktree: (ref: WorktreeRef) =>
		window.phingoo.codeNav.watchWorktree(ref),
	unwatchWorktree: (ref: WorktreeRef) =>
		window.phingoo.codeNav.unwatchWorktree(ref),
	refreshWorktree: (ref: WorktreeRef, changedFiles?: string[]) =>
		window.phingoo.codeNav.refreshWorktree({ ...ref, changedFiles }),
};
