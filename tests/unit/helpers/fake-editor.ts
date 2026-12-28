import { useEffect } from "react";
import type { UseActiveWorkspace } from "../../../src/app/hooks/use-active-workspace";
import { registerInlineEditor } from "../../../src/features/viewer/inline-editor-registry";

type Answer = "proceed" | "cancel";

const closed = () => ({
	/** The workspace in which a file is open; none if empty. */
	workspaceId: "",
	hasEdits: false,
	/** How often the operator was asked about them. */
	asked: 0,
	/** How often edits went with the editor, unasked. */
	lost: 0,
	/** Answers the question that is open. */
	reply: null as ((answer: Answer) => void) | null,
});

/** What the inline editor does with the registry, without its content. */
export const editor = {
	...closed(),
	reset: () => Object.assign(editor, closed()),
	answer: (answer: Answer) => {
		if (answer === "proceed") editor.hasEdits = false;
		const { reply } = editor;
		editor.reply = null;
		reply?.(answer);
	},
};

/** Like the real one, it is there only while its session is on the screen. */
export function useFakeEditor(workspaces: UseActiveWorkspace): void {
	const { activeWorkspaceId, workspaceState } = workspaces;
	const worktreeId = workspaceState.selectedWorktreeId;
	useEffect(() => {
		if (!worktreeId || activeWorkspaceId !== editor.workspaceId) return;
		let hasMoved = false;
		const close = registerInlineEditor(
			{ workspaceId: activeWorkspaceId, worktreeId, relativePath: "a.ts" },
			{
				isDirty: () => editor.hasEdits,
				followWorktree: (movedIds) => {
					hasMoved = worktreeId in movedIds;
				},
				requestSwitch: async () => {
					if (!editor.hasEdits) return "proceed";
					if (editor.reply) return "cancel";
					editor.asked++;
					return new Promise((reply) => {
						editor.reply = reply;
					});
				},
			},
		);
		return () => {
			if (editor.hasEdits && !hasMoved) editor.lost++;
			editor.reply = null;
			close();
		};
	}, [activeWorkspaceId, worktreeId]);
}
