import type { AgentRunState } from "../../../shared/models/agent-run-state.js";
import type { SessionEvent, SessionMeta } from "./format.js";

// Ground truth, derived from events.jsonl ALONE. Nothing in this file may
// import the detector, an adapter or the replay: the labels must not depend
// on the thing they are used to score. The vocabulary is documented in
// scripts/attention-bench/README.md.
export type TruthSpan = {
	/** Seconds since meta.startedAtMs. */
	t0: number;
	t1: number;
	state: AgentRunState;
	/** How the recorder knew (the label's `basis`), or "no-label" / "exit". */
	basis: string;
};

const LABEL_STATES: ReadonlySet<string> = new Set([
	"working",
	"waiting",
	"done",
	"failed",
	"unknown",
]);

export type LabelProblem = { ts: number; problem: string };

export type LabelResult = {
	spans: TruthSpan[];
	/** Malformed label events (reported, never silently dropped). */
	problems: LabelProblem[];
};

function labelOf(
	event: SessionEvent,
): { state: AgentRunState; basis: string } | string | null {
	if (event.kind === "exit") {
		const code = (event.data as { exitCode?: unknown } | undefined)?.exitCode;
		if (typeof code !== "number") return null;
		return { state: code === 0 ? "done" : "failed", basis: "exit" };
	}
	if (event.name !== "label") return null;
	const data = event.data as { state?: unknown; basis?: unknown } | undefined;
	if (
		!data ||
		typeof data.state !== "string" ||
		!LABEL_STATES.has(data.state)
	) {
		return `label event with invalid state: ${JSON.stringify(event.data)}`;
	}
	if (typeof data.basis !== "string" || data.basis === "") {
		return "label event without a basis";
	}
	return { state: data.state as AgentRunState, basis: data.basis };
}

/**
 * The true-state timeline over [0, endSec]. Time before the first label is
 * "unknown" (never scored). A label holds until the next one. An exit event
 * sets done/failed for the rest of the recording unless the current label is
 * an explicit "unknown" (the driver said it stopped knowing, e.g. before the
 * recorder kills the CLI).
 */
export function deriveLabels(
	events: readonly SessionEvent[],
	meta: Pick<SessionMeta, "startedAtMs">,
	endSec: number,
): LabelResult {
	const problems: LabelProblem[] = [];
	const ordered = events
		.map((event, index) => ({ event, index }))
		.sort((a, b) => a.event.ts - b.event.ts || a.index - b.index);

	const spans: TruthSpan[] = [];
	let current: TruthSpan = {
		t0: 0,
		t1: endSec,
		state: "unknown",
		basis: "no-label",
	};
	let explicitUnknown = false;
	for (const { event } of ordered) {
		const label = labelOf(event);
		if (label === null) continue;
		if (typeof label === "string") {
			problems.push({ ts: event.ts, problem: label });
			continue;
		}
		if (event.kind === "exit" && explicitUnknown) continue;
		explicitUnknown = event.kind !== "exit" && label.state === "unknown";
		if (label.state === current.state) continue;
		const t = Math.min(
			endSec,
			Math.max(0, (event.ts - meta.startedAtMs) / 1000),
		);
		if (t > current.t0) {
			spans.push({ ...current, t1: t });
			current = { t0: t, t1: endSec, ...label };
		} else {
			// Same instant as the previous change: the later label wins.
			current = { ...current, ...label };
			const prev = spans[spans.length - 1];
			if (prev && prev.state === current.state) {
				spans.pop();
				current = { ...prev, t1: endSec };
			}
		}
	}
	if (current.t1 > current.t0 || spans.length === 0) spans.push(current);
	return { spans, problems };
}
