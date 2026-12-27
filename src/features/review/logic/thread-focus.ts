/**
 * For what a thread begins and is answered later. Tells at the answer whether
 * the focus may go to the diff: it still is in that thread, or went away with
 * it. Anywhere else the operator, or a jump, has taken it.
 */
export const watchThreadFocus = () => {
	const thread = document.activeElement?.closest(".shell-inline-thread");
	return () => {
		const focused = document.activeElement;
		return focused === document.body || !!thread?.contains(focused);
	};
};
