import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { reviewComments } from "../../../lib/desktop-client";
import { commentEdits } from "../logic/comment-edits";
import type { ReviewComment } from "../../../../shared/models/review-comment";
import type { ReviewCreateRequest } from "../../../../shared/contracts/review-comments";

export function useReviewComments(worktreeId: string | null) {
	const [comments, setComments] = useState<ReviewComment[]>([]);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const lastAskedRef = useRef(0);
	const lastShownRef = useRef(0);

	const refresh = useCallback(async () => {
		if (!worktreeId) {
			setComments([]);
			return;
		}
		const asked = ++lastAskedRef.current;
		setLoading(true);
		setError(null);
		try {
			const { comments } = await reviewComments.list(worktreeId);
			// It can have a text from before a save that is on the screen already.
			if (asked < lastShownRef.current) return;
			lastShownRef.current = asked;
			commentEdits.keepOnly(worktreeId, comments);
			// At once: `update` promises its caller that the text is there.
			flushSync(() => setComments(comments));
		} catch (e) {
			setError((e as Error).message ?? "failed to load review comments");
		} finally {
			setLoading(false);
		}
	}, [worktreeId]);

	const refreshRef = useRef(refresh);
	useEffect(() => {
		refreshRef.current = refresh;
		void refresh();
		const off = reviewComments.onChanged(() => {
			void refresh();
		});
		return off;
	}, [refresh]);

	const create = useCallback(
		(input: Omit<ReviewCreateRequest, "worktreeId">) => {
			if (!worktreeId) throw new Error("no worktree selected");
			return reviewComments.create({ ...input, worktreeId });
		},
		[worktreeId],
	);

	const markAddressed = useCallback(
		(commentId: string) => reviewComments.markAddressed(commentId),
		[],
	);
	const reopen = useCallback(
		(commentId: string) => reviewComments.reopen(commentId),
		[],
	);
	const remove = useCallback(
		(commentId: string) => reviewComments.delete(commentId),
		[],
	);
	const restore = useCallback(
		(comment: ReviewComment) => reviewComments.restore(comment),
		[],
	);

	/**
	 * Resolves only when the comment has its new text here too. Else the thread
	 * would end its edit, and offer the old text to the next one.
	 */
	const update = useCallback(async (commentId: string, body: string) => {
		const answer = await reviewComments.update(commentId, body);
		if (answer.ok) await refreshRef.current();
		return answer;
	}, []);

	const clearAddressed = useCallback(() => {
		if (!worktreeId) return Promise.resolve({ ok: true as const, removed: 0 });
		const ids = comments
			.filter((c) => c.status === "addressed")
			.map((c) => c.id);
		return reviewComments.bulkRemoveAddressed(worktreeId, ids);
	}, [worktreeId, comments]);

	return {
		comments,
		loading,
		error,
		refresh,
		create,
		markAddressed,
		reopen,
		remove,
		restore,
		update,
		clearAddressed,
	};
}
