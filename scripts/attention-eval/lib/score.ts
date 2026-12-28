// Judges state entries, not seconds: each labelled state is one event a detector
// either announced in time or did not.
import type { PredictedEntry } from "./replay.js";

/** What a detector is judged on, one row of the report each. */
export type Capability =
	| "working"
	| "explicit-waiting"
	| "conversational-waiting"
	| "ready"
	| "failed";

/** Who said what the true state was. */
export type LabelSource = "recording" | "self-report" | "model";

export type ReferenceEvent = {
	caseId: string;
	sessionId: string;
	turn: number;
	capability: Capability;
	/** Ms on the session's clock; null for an example that has no timing. */
	startMs: number | null;
	endMs: number | null;
	/** Only a reliable onset can time a detection. */
	onset: "reliable" | "unreliable" | "none";
};

export type ScoreInput = {
	capability: Capability;
	references: ReferenceEvent[];
	entries: PredictedEntry[];
	/** Where it is known whether the capability's state holds. */
	labelled: { sessionId: string; startMs: number; endMs: number }[];
	uncertain: number;
	unlabelled: number;
};

export type CapabilityScore = {
	/** Reference events. */
	labelled: number;
	/** Entries that could be judged right or wrong. */
	predicted: number;
	truePositives: number;
	falsePositives: number;
	misses: number;
	/** Misses during which the detector only ever said it did not know. */
	abstentions: number;
	uncertain: number;
	unlabelled: number;
	unscoredPredictions: number;
	coverageMs: number;
	precision: number | null;
	recall: number | null;
	p95DelayMs: number | null;
	timedMatches: number;
	untimedMatches: number;
	missedCaseIds: string[];
};

const isAbstention = (e: PredictedEntry) =>
	e.capability === "unknown" || e.capability === "turn-end";

/**
 * What a detector had said at the reference's start (null for nothing yet, or
 * for an untimed example) and what it said while the reference lasted.
 */
export function saidDuring(
	reference: ReferenceEvent,
	entries: readonly PredictedEntry[],
): { held: PredictedEntry | null; inside: PredictedEntry[] } {
	const { startMs, endMs, sessionId, caseId } = reference;
	if (startMs === null || endMs === null) {
		return { held: null, inside: entries.filter((e) => e.caseId === caseId) };
	}
	let held: PredictedEntry | null = null;
	const inside: PredictedEntry[] = [];
	for (const e of entries) {
		if (e.sessionId !== sessionId || e.atMs === null) continue;
		if (e.atMs < startMs) {
			if (held === null || e.atMs >= (held.atMs as number)) held = e;
		} else if (e.atMs < endMs) {
			inside.push(e);
		}
	}
	inside.sort((a, b) => (a.atMs as number) - (b.atMs as number));
	return { held, inside };
}

/** Nearest rank, so the result is a delay that was measured. */
function p95(delays: number[]): number | null {
	if (delays.length === 0) return null;
	const sorted = [...delays].sort((a, b) => a - b);
	return sorted[Math.ceil((95 * sorted.length) / 100) - 1];
}

export function scoreCapability(i: ScoreInput): CapabilityScore {
	const references = i.references
		.filter((r) => r.capability === i.capability)
		.sort((a, b) => a.caseId.localeCompare(b.caseId));
	const claims = i.entries.filter((e) => e.capability === i.capability);
	const matched = new Set<PredictedEntry>();
	const delays: number[] = [];
	const missedCaseIds: string[] = [];
	let abstentions = 0;

	for (const reference of references) {
		const { held, inside } = saidDuring(reference, i.entries);
		const hit = inside.find(
			(e) => e.capability === i.capability && !matched.has(e),
		);
		if (!hit) {
			missedCaseIds.push(reference.caseId);
			const silent = held === null || isAbstention(held);
			if (silent && inside.every(isAbstention)) abstentions++;
			continue;
		}
		matched.add(hit);
		if (
			reference.onset === "reliable" &&
			reference.startMs !== null &&
			hit.atMs !== null
		) {
			delays.push(hit.atMs - reference.startMs);
		}
	}

	const cases = new Set(i.references.map((r) => r.caseId));
	const judged = (e: PredictedEntry) =>
		matched.has(e) ||
		(e.caseId !== undefined && cases.has(e.caseId)) ||
		(e.atMs !== null &&
			i.labelled.some(
				(span) =>
					span.sessionId === e.sessionId &&
					(e.atMs as number) >= span.startMs &&
					(e.atMs as number) < span.endMs,
			));
	const predicted = claims.filter(judged).length;
	const truePositives = matched.size;

	return {
		labelled: references.length,
		predicted,
		truePositives,
		falsePositives: predicted - truePositives,
		misses: missedCaseIds.length,
		abstentions,
		uncertain: i.uncertain,
		unlabelled: i.unlabelled,
		unscoredPredictions: claims.length - predicted,
		coverageMs: i.labelled.reduce((ms, s) => ms + s.endMs - s.startMs, 0),
		precision: predicted > 0 ? truePositives / predicted : null,
		recall: references.length > 0 ? truePositives / references.length : null,
		p95DelayMs: p95(delays),
		timedMatches: delays.length,
		untimedMatches: truePositives - delays.length,
		missedCaseIds,
	};
}

/** Which readings say what a label says. `done` is either end of a turn. */
const AGREEING: Record<string, readonly PredictedEntry["capability"][]> = {
	working: ["working"],
	waiting: ["waiting", "explicit-waiting", "conversational-waiting"],
	done: ["turn-end", "ready", "conversational-waiting"],
	failed: ["failed"],
};

/**
 * A CLI at its prompt before any turn, or gone, reads as no capability at all,
 * yet it is what a `done` label describes.
 */
const AT_REST = /^terminal\.exit$|\.(?:exited|idle-prompt|idle-composer)$/;

/**
 * How much of the labelled time a detector's latest reading agreed with the
 * label. Secondary to the entry scores: nothing is decided from it.
 */
export function timeAgreement(
	spans: readonly {
		sessionId: string;
		startMs: number;
		endMs: number;
		state: string;
	}[],
	entries: readonly PredictedEntry[],
): { agreeingMs: number; labelledMs: number } {
	const bySession = new Map<string, PredictedEntry[]>();
	for (const e of entries) {
		if (e.atMs === null) continue;
		const of = bySession.get(e.sessionId);
		if (of) of.push(e);
		else bySession.set(e.sessionId, [e]);
	}
	for (const of of bySession.values()) {
		of.sort((a, b) => (a.atMs as number) - (b.atMs as number));
	}

	let agreeingMs = 0;
	let labelledMs = 0;
	for (const span of spans) {
		if (span.state === "unknown") continue;
		labelledMs += span.endMs - span.startMs;
		const agreeing = AGREEING[span.state] ?? [];
		let held = false;
		let from = span.startMs;
		for (const e of bySession.get(span.sessionId) ?? []) {
			const at = e.atMs as number;
			if (at >= span.endMs) break;
			if (at > from) {
				if (held) agreeingMs += at - from;
				from = at;
			}
			held =
				agreeing.includes(e.capability) ||
				(span.state === "done" &&
					e.capability === "unknown" &&
					AT_REST.test(e.rule));
		}
		if (held) agreeingMs += span.endMs - from;
	}
	return { agreeingMs, labelledMs };
}
