// Which turn a stored self-report came from, when only one can have made it.
import { CALL_TOLERANCE_MS } from "../../../services/attention/conversation/read-turn-reply.js";

export type TurnRange = {
	conversationId: string;
	turn: number;
	startMs: number;
	endMs: number;
	statusCalls: readonly { state: string; atMs: number }[];
};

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
