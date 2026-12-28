/** The terminal that the last jump went to; none if that was a session. */
let lastTerminalId: string | undefined;
let isFocusToCome = false;

let pressed = 0;
let arrivals = 0;
const underWay = new Set<number>();

/**
 * Runs a jump. `go` calls `arrive` in the step in which it shows its target, and
 * from then on nothing may take the focus from its terminal by itself.
 */
export async function runJump(
	go: (arrive: (terminalSessionId?: string) => void) => Promise<void>,
): Promise<void> {
	const id = ++pressed;
	underWay.add(id);
	try {
		await go((terminalSessionId) => {
			arrivals++;
			lastTerminalId = terminalSessionId;
		});
	} finally {
		underWay.delete(id);
	}
}

/**
 * A jump shows its terminal at once, but that can take the focus only when it is
 * drawn. Whoever says that it will come also says when it has, or never will.
 */
export const setFocusToCome = (isToCome: boolean): void => {
	isFocusToCome = isToCome;
};

/**
 * Whether the operator is in the terminal that the last jump went to, or will be
 * in a moment.
 */
export const isFocusAtJump = (): boolean => {
	if (isFocusToCome) return true;
	const pane = document.activeElement?.closest("[data-terminal-session-id]");
	return (
		!!pane && pane.getAttribute("data-terminal-session-id") === lastTerminalId
	);
};

/**
 * Tells later whether what is ordered now has to leave the screen to a jump: one
 * that has arrived since this call, or one that was pressed since and may still
 * arrive.
 */
export const watchJumps = () => {
	const [pressedBefore, arrivalsBefore] = [pressed, arrivals];
	return (): boolean =>
		arrivals > arrivalsBefore || [...underWay].some((id) => id > pressedBefore);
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
