type Jump = { terminalSessionId: string; end: () => void };

let last: Jump | null = null;

/** Ends a jump at its terminal, which nothing may take the focus from by itself. */
export const endJump = (jump: Jump): void => {
	last = jump;
	jump.end();
};

const isFocusAtJump = (): boolean => {
	const pane = document.activeElement?.closest("[data-terminal-session-id]");
	return (
		!!pane &&
		pane.getAttribute("data-terminal-session-id") === last?.terminalSessionId
	);
};

/** Tells later whether a jump has come since this call. */
export const watchJumps = () => {
	const before = last;
	return (): boolean => last !== before;
};

/**
 * For a pane or a view that was ordered before a jump and has come after it: the
 * jump has the last word, unless the operator has left its terminal since.
 */
export const endJumpAgain = (): void => {
	if (isFocusAtJump()) last?.end();
};

/**
 * For `onCloseAutoFocus`: a menu gives the focus back to its opener once it has
 * faded out, and a jump can have come in that time.
 */
export const leaveFocusAtJump =
	(then?: (event: Event) => void) =>
	(event: Event): void => {
		if (isFocusAtJump()) event.preventDefault();
		then?.(event);
	};
