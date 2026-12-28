// Which turn a stored self-report came from, when only one can have made it.

export type TurnRange = {
	conversationId: string;
	turn: number;
	startMs: number;
	endMs: number;
	statusCalls: readonly { state: string; atMs: number }[];
};

/**
 * Between a transcript noting the call and the app receiving it: both clocks
 * are this machine's, and the call takes well under a second unless the machine
 * is loaded. A call held back longer, say for a permission, stays unmatched.
 */
const CALL_TOLERANCE_MS = 5_000;

export function associateReport(
	r: { state: string; atMs: number },
	turns: readonly TurnRange[],
): TurnRange | null {
	const [match, second] = turns.filter(
		(turn) =>
			r.atMs >= turn.startMs &&
			r.atMs <= turn.endMs &&
			turn.statusCalls.some(
				(call) =>
					call.state === r.state &&
					Math.abs(call.atMs - r.atMs) <= CALL_TOLERANCE_MS,
			),
	);
	return match !== undefined && second === undefined ? match : null;
}
