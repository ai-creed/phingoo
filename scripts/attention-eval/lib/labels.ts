// Ground truth from the recorder's events alone. Nothing here may use a screen
// reader or a replay: labels must not depend on what they are used to score.
import type { RecordedSession, SessionEvent } from "./corpus.js";

export type LabelState = "working" | "waiting" | "done" | "failed" | "unknown";

export type LabelledSpan = {
	/** Ms since the start of the recording. */
	startMs: number;
	endMs: number;
	state: LabelState;
	/** How the recorder knew, or "no-label" / "exit". */
	basis: string;
};

const STATES: ReadonlySet<unknown> = new Set<LabelState>([
	"working",
	"waiting",
	"done",
	"failed",
	"unknown",
]);

type Label = Pick<LabelledSpan, "state" | "basis">;

/** A label, the problem with one, or null for an event that is neither. */
function labelOf(event: SessionEvent): Label | string | null {
	const data = event.data as
		| { state?: unknown; basis?: unknown; exitCode?: unknown }
		| undefined;
	if (event.kind === "exit") {
		if (typeof data?.exitCode !== "number") return null;
		return { state: data.exitCode === 0 ? "done" : "failed", basis: "exit" };
	}
	if (event.name !== "label") return null;
	if (!STATES.has(data?.state)) return "label with an invalid state";
	if (typeof data?.basis !== "string" || data.basis === "") {
		return "label without a basis";
	}
	return { state: data.state as LabelState, basis: data.basis };
}

/**
 * The true-state timeline of a whole recording. A label holds until the next
 * one. An exit ends the recording in done or failed, unless the recorder had
 * said it stopped knowing (it does before it kills a CLI).
 */
export function deriveLabels(s: RecordedSession): {
	spans: LabelledSpan[];
	problems: string[];
} {
	const problems: string[] = [];
	const spans: LabelledSpan[] = [];
	let current: LabelledSpan = {
		startMs: 0,
		endMs: s.endMs,
		state: "unknown",
		basis: "no-label",
	};
	let stoppedKnowing = false;
	// The sort is stable, so events of one instant keep their recorded order.
	for (const event of [...s.events].sort((a, b) => a.ts - b.ts)) {
		const label = labelOf(event);
		if (label === null) continue;
		const at = event.ts - s.startedAtMs;
		if (typeof label === "string") {
			problems.push(`${label} at ${at} ms`);
			// Whatever it meant to say, the previous state may have ended here.
			enter(at, { state: "unknown", basis: "invalid-label" });
			continue;
		}
		if (event.kind === "exit" && stoppedKnowing) continue;
		stoppedKnowing = event.kind !== "exit" && label.state === "unknown";
		enter(at, label);
	}
	// An exit at the very end still says how the run ended.
	if (
		current.endMs > current.startMs ||
		current.basis === "exit" ||
		spans.length === 0
	) {
		spans.push(current);
	}
	return { spans, problems };

	function enter(at: number, label: Label): void {
		if (label.state === current.state) return;
		const startMs = Math.min(s.endMs, Math.max(0, at));
		if (startMs > current.startMs) {
			spans.push({ ...current, endMs: startMs });
			current = { startMs, endMs: s.endMs, ...label };
			return;
		}
		// Same instant as the previous change: the later label wins.
		current = { ...current, ...label };
		const previous = spans.at(-1);
		if (previous?.state === current.state) {
			spans.pop();
			current = { ...previous, endMs: s.endMs };
		}
	}
}
