import type { TurnWindow } from "../candidate-tracker.js";
import type { TranscriptRecord } from "./types.js";

export type ReplyEvidence =
	| {
			kind: "completed";
			text: string;
			startedAt: number;
			completedAt: number;
	  }
	| { kind: "failed"; startedAt: number }
	/** May still be written: retry. */
	| { kind: "pending"; reason: string }
	/** Retrying cannot help. */
	| { kind: "unusable"; reason: string };

const pending = (reason: string): ReplyEvidence => ({
	kind: "pending",
	reason,
});
const unusable = (reason: string): ReplyEvidence => ({
	kind: "unusable",
	reason,
});

/** The reply to the transcript's last prompt, if that prompt is this turn's. */
export function selectReply(
	records: readonly TranscriptRecord[],
	w: TurnWindow,
): ReplyEvidence {
	const start = records.filter((r) => r.kind === "turn-start").at(-1);
	if (!start || start.at < w.notBefore || start.at > w.endedAt) {
		return pending("no-start");
	}
	const startIndex = records.lastIndexOf(start);
	const after = records.slice(startIndex + 1);
	const ends = after.filter((r) => r.kind === "turn-end");
	const mine = ends.filter((r) => r.turnId === start.turnId);
	if (
		start.turnId === null ||
		ends.some((r) => r.turnId === null) ||
		mine.length > 1
	) {
		return unusable("ambiguous-turn");
	}
	const end = mine[0];
	if (!end) return pending("no-end");

	const older = new Set(
		records
			.slice(0, startIndex)
			.filter((r) => r.kind === "turn-start")
			.map((r) => r.turnId),
	);
	const followed = after
		.slice(after.indexOf(end) + 1)
		.some(
			(r) =>
				r.kind !== "self-report" &&
				!(r.kind === "turn-end" && older.has(r.turnId)),
		);
	if (followed) return pending("active");

	switch (end.outcome) {
		case "completed":
			return {
				kind: "completed",
				text: end.text,
				startedAt: start.at,
				completedAt: end.at,
			};
		case "error":
			return { kind: "failed", startedAt: start.at };
		case "empty":
			return pending("empty");
		default:
			return unusable(end.outcome);
	}
}
