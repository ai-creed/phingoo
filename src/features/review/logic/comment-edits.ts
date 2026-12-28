import type { ReviewComment } from "../../../../shared/models/review-comment";

type Edit = {
	worktreeId: string;
	body: string;
	lastSave?: { body: string };
};

const edits = new Map<string, Edit>();
const listeners = new Set<() => void>();

const tell = () => {
	for (const listener of listeners) listener();
};

/**
 * The unsaved edits of review comments, by comment. A thread goes away with its
 * file view, what was typed into it must not. A store, because a text field
 * that gets its text through App and the threads' own React roots loses the
 * caret with each letter.
 */
export const commentEdits = {
	subscribe: (listener: () => void) => {
		listeners.add(listener);
		return () => void listeners.delete(listener);
	},
	get: (commentId: string) => edits.get(commentId)?.body ?? null,
	set: ({ id, worktreeId }: ReviewComment, body: string) => {
		const edit = edits.get(id);
		if (edit) Object.assign(edit, { worktreeId, body });
		else edits.set(id, { worktreeId, body });
		tell();
	},
	end: (commentId: string) => {
		if (edits.delete(commentId)) tell();
	},
	/**
	 * For a save of the text as it is now: what to call once it is saved. Ends the
	 * edit, unless it has another text by then, was saved again or is one begun
	 * since.
	 */
	whenSaved: (commentId: string) => {
		const saved = edits.get(commentId);
		const save = { body: saved?.body ?? "" };
		if (saved) saved.lastSave = save;
		return () => {
			const edit = edits.get(commentId);
			const isSaved = edit?.lastSave === save && edit.body === save.body;
			if (isSaved) commentEdits.end(commentId);
			return isSaved;
		};
	},
	/** Ends the edits of comments that the worktree does not have any more. */
	keepOnly: (worktreeId: string, comments: ReviewComment[]) => {
		const ids = new Set(comments.map(({ id }) => id));
		for (const [id, edit] of [...edits]) {
			if (edit.worktreeId === worktreeId && !ids.has(id)) commentEdits.end(id);
		}
	},
};
