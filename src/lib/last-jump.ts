/** Without a terminal it goes to a session. */
type Jump = { terminalSessionId?: string; end: () => void };

let last: Jump | null = null;

let pressed = 0;
let arrived = 0;
const underWay = new Set<number>();

/**
 * Runs a jump. `go` calls `arrive` in the step in which it shows its target, and
 * from then on nothing may take the focus from its terminal by itself.
 */
export async function runJump(
	go: (arrive: (jump: Jump) => void) => Promise<void>,
): Promise<void> {
	const id = ++pressed;
	underWay.add(id);
	try {
		await go((jump) => {
			arrived = id;
			last = jump;
			jump.end();
		});
	} finally {
		underWay.delete(id);
	}
}

const isFocusAtJump = (): boolean => {
	const pane = document.activeElement?.closest("[data-terminal-session-id]");
	return (
		!!pane &&
		pane.getAttribute("data-terminal-session-id") === last?.terminalSessionId
	);
};

/**
 * Tells later whether the operator has pressed for a jump since this call. One
 * that has failed or was canceled does not count.
 */
export const watchJumps = () => {
	const before = pressed;
	return (): boolean => [arrived, ...underWay].some((id) => id > before);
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
