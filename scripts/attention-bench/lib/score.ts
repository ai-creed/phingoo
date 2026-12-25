import type { AgentRunState } from "../../../shared/models/agent-run-state.js";
import type { SessionMeta, SessionTier } from "./format.js";
import type { TruthSpan } from "./label.js";
import type { TimelineSpan } from "./replay.js";

// Every definition here is written out in scripts/attention-bench/README.md.
// All times are seconds since the session start.
export const GRACE_SEC = 2;
export const FALSE_WAITING_WINDOW_SEC = 2;
export const MIN_WAITING_SEC = 1;

export const STATES: readonly AgentRunState[] = [
	"working",
	"waiting",
	"done",
	"failed",
	"unknown",
];
export type ScoredState = Exclude<AgentRunState, "unknown">;
export const SCORED_STATES: readonly ScoredState[] = [
	"working",
	"waiting",
	"done",
	"failed",
];

export type Confusion = Record<string, Record<string, number>>;

export type Transition = {
	at: number;
	to: ScoredState;
	/** Seconds until the detector showed `to`; null = not before the next true transition. */
	delaySec: number | null;
};

export type Disagreement = {
	t0: number;
	t1: number;
	truth: AgentRunState;
	detected: AgentRunState;
	rule: string;
	basis: string;
};

export type SessionScore = {
	id: string;
	cli: string;
	cliVersion: string;
	tier: SessionTier;
	origin: SessionMeta["origin"];
	recordedSec: number;
	/** Seconds with a known true state: the denominator of everything. */
	labelledSec: number;
	/** Labelled seconds whose label basis starts with "screen." (weaker evidence). */
	screenLabelledSec: number;
	agreeStrictSec: number;
	agreeGraceSec: number;
	falseWaiting: number;
	falseWaitingAt: number[];
	/** Detector entries into waiting while the truth is unknown: not scored. */
	unscoredWaitingEntries: number;
	waitingIntervals: number;
	missedWaiting: number;
	transitions: Transition[];
	confusion: Confusion;
	disagreements: Disagreement[];
};

function emptyConfusion(): Confusion {
	const c: Confusion = {};
	for (const t of SCORED_STATES) {
		c[t] = {};
		for (const d of STATES) c[t][d] = 0;
	}
	return c;
}

function stateAt<T extends { t0: number; t1: number }>(
	spans: readonly T[],
	t: number,
): T | null {
	for (const s of spans) if (t >= s.t0 && t < s.t1) return s;
	return null;
}

function overlaps(
	spans: readonly { t0: number; t1: number; state: AgentRunState }[],
	state: AgentRunState,
	from: number,
	to: number,
): boolean {
	// Closed on both sides: a true waiting that ends exactly 2 s before the
	// detector's transition still counts as "within 2 s".
	return spans.some((s) => s.state === state && s.t0 <= to && s.t1 >= from);
}

export function scoreSession(
	meta: Pick<
		SessionMeta,
		"id" | "cli" | "cliVersion" | "tier" | "origin" | "durationSec"
	>,
	truth: readonly TruthSpan[],
	detectedRaw: readonly TimelineSpan[],
): SessionScore {
	const end = truth.length > 0 ? truth[truth.length - 1].t1 : 0;
	// The detector timeline is clipped to the labelled recording and padded
	// with "unknown" where it says nothing.
	const detected: TimelineSpan[] = [];
	let cursor = 0;
	for (const s of detectedRaw) {
		const t0 = Math.max(s.t0, cursor);
		const t1 = Math.min(s.t1, end);
		if (t1 <= t0) continue;
		if (t0 > cursor) {
			detected.push({ t0: cursor, t1: t0, state: "unknown", rule: "none" });
		}
		const prev = detected[detected.length - 1];
		if (prev && prev.state === s.state && prev.t1 === t0) prev.t1 = t1;
		else detected.push({ ...s, t0, t1 });
		cursor = t1;
	}
	if (cursor < end) {
		detected.push({ t0: cursor, t1: end, state: "unknown", rule: "none" });
	}

	// True transitions: the start of every labelled span (the first label
	// included: it is the first moment the truth is known).
	const transitionTimes = truth
		.filter((s) => s.state !== "unknown")
		.map((s) => s.t0);

	const cuts = new Set<number>([0, end]);
	for (const s of truth) cuts.add(s.t0).add(s.t1);
	for (const s of detected) cuts.add(s.t0).add(s.t1);
	for (const t of transitionTimes) cuts.add(Math.min(end, t + GRACE_SEC));
	const points = [...cuts]
		.filter((t) => t >= 0 && t <= end)
		.sort((a, b) => a - b);

	const score: SessionScore = {
		id: meta.id,
		cli: meta.cli,
		cliVersion: meta.cliVersion,
		tier: meta.tier,
		origin: meta.origin,
		recordedSec: meta.durationSec,
		labelledSec: 0,
		screenLabelledSec: 0,
		agreeStrictSec: 0,
		agreeGraceSec: 0,
		falseWaiting: 0,
		falseWaitingAt: [],
		unscoredWaitingEntries: 0,
		waitingIntervals: 0,
		missedWaiting: 0,
		transitions: [],
		confusion: emptyConfusion(),
		disagreements: [],
	};

	for (let i = 0; i + 1 < points.length; i++) {
		const a = points[i];
		const b = points[i + 1];
		const len = b - a;
		if (len <= 0) continue;
		const t = stateAt(truth, a);
		if (!t || t.state === "unknown") continue;
		const d = stateAt(detected, a);
		const dState = d?.state ?? "unknown";
		score.labelledSec += len;
		if (t.basis.startsWith("screen.")) score.screenLabelledSec += len;
		score.confusion[t.state][dState] += len;
		if (dState === t.state) {
			score.agreeStrictSec += len;
			score.agreeGraceSec += len;
			continue;
		}
		if (a < t.t0 + GRACE_SEC) score.agreeGraceSec += len;
		const last = score.disagreements[score.disagreements.length - 1];
		if (
			last &&
			last.t1 === a &&
			last.truth === t.state &&
			last.detected === dState
		) {
			last.t1 = b;
		} else {
			score.disagreements.push({
				t0: a,
				t1: b,
				truth: t.state,
				detected: dState,
				rule: d?.rule ?? "none",
				basis: t.basis,
			});
		}
	}

	// False "needs you": the detector ENTERS waiting with no true waiting
	// within +-2 s of that moment.
	for (let i = 0; i < detected.length; i++) {
		const s = detected[i];
		if (s.state !== "waiting") continue;
		if (i > 0 && detected[i - 1].state === "waiting") continue;
		const t = stateAt(truth, s.t0);
		const near = overlaps(
			truth,
			"waiting",
			s.t0 - FALSE_WAITING_WINDOW_SEC,
			s.t0 + FALSE_WAITING_WINDOW_SEC,
		);
		if (near) continue;
		if (!t || t.state === "unknown") {
			score.unscoredWaitingEntries++;
			continue;
		}
		score.falseWaiting++;
		score.falseWaitingAt.push(s.t0);
	}

	// Missed waiting: a true waiting interval (>= 1 s) the detector never
	// showed as waiting at any point.
	for (const s of truth) {
		if (s.state !== "waiting" || s.t1 - s.t0 < MIN_WAITING_SEC) continue;
		score.waitingIntervals++;
		const hit = detected.some(
			(d) => d.state === "waiting" && d.t0 < s.t1 && d.t1 > s.t0,
		);
		if (!hit) score.missedWaiting++;
	}

	// Delay: from each true transition until the detector shows that state.
	for (const s of truth) {
		if (s.state === "unknown") continue;
		let delaySec: number | null = null;
		for (const d of detected) {
			if (d.state !== s.state || d.t1 <= s.t0 || d.t0 >= s.t1) continue;
			delaySec = Math.max(0, d.t0 - s.t0);
			break;
		}
		score.transitions.push({ at: s.t0, to: s.state, delaySec });
	}
	return score;
}

/** Nearest-rank percentile (p in 0..1) of an unsorted list; null when empty. */
export function percentile(
	values: readonly number[],
	p: number,
): number | null {
	if (values.length === 0) return null;
	const sorted = [...values].sort((a, b) => a - b);
	const rank = Math.max(1, Math.ceil(p * sorted.length));
	return sorted[Math.min(sorted.length, rank) - 1];
}

export type DelayStats = {
	transitions: number;
	/** Transitions the detector never matched before the next true one. */
	unmatched: number;
	medianSec: number | null;
	p95Sec: number | null;
	/** p95 with unmatched transitions counted as never (null = never). */
	p95InclUnmatchedSec: number | null;
};

function delayStats(transitions: readonly Transition[]): DelayStats {
	const matched = transitions
		.filter((t) => t.delaySec !== null)
		.map((t) => t.delaySec as number);
	const all = transitions.map((t) => t.delaySec ?? Number.POSITIVE_INFINITY);
	const p95All = percentile(all, 0.95);
	return {
		transitions: transitions.length,
		unmatched: transitions.length - matched.length,
		medianSec: percentile(matched, 0.5),
		p95Sec: percentile(matched, 0.95),
		p95InclUnmatchedSec:
			p95All === null || !Number.isFinite(p95All) ? null : p95All,
	};
}

export type Aggregate = {
	sessions: number;
	agentHours: number;
	recordedHours: number;
	screenLabelledShare: number | null;
	agreementStrict: number | null;
	agreementGrace: number | null;
	falseWaiting: number;
	falseWaitingPer1000h: number | null;
	unscoredWaitingEntries: number;
	waitingIntervals: number;
	missedWaiting: number;
	missedWaitingShare: number | null;
	delay: Record<"all" | ScoredState, DelayStats>;
	/** Seconds, confusion[true][detected]. */
	confusion: Confusion;
};

export function aggregate(scores: readonly SessionScore[]): Aggregate {
	let labelled = 0;
	let recorded = 0;
	let screenLabelled = 0;
	let strict = 0;
	let grace = 0;
	let falseWaiting = 0;
	let unscored = 0;
	let intervals = 0;
	let missed = 0;
	const confusion = emptyConfusion();
	const transitions: Transition[] = [];
	for (const s of scores) {
		labelled += s.labelledSec;
		recorded += s.recordedSec;
		screenLabelled += s.screenLabelledSec;
		strict += s.agreeStrictSec;
		grace += s.agreeGraceSec;
		falseWaiting += s.falseWaiting;
		unscored += s.unscoredWaitingEntries;
		intervals += s.waitingIntervals;
		missed += s.missedWaiting;
		transitions.push(...s.transitions);
		for (const t of SCORED_STATES) {
			for (const d of STATES) confusion[t][d] += s.confusion[t][d];
		}
	}
	const hours = labelled / 3600;
	const delay = { all: delayStats(transitions) } as Aggregate["delay"];
	for (const state of SCORED_STATES) {
		delay[state] = delayStats(transitions.filter((t) => t.to === state));
	}
	return {
		sessions: scores.length,
		agentHours: hours,
		recordedHours: recorded / 3600,
		screenLabelledShare: labelled > 0 ? screenLabelled / labelled : null,
		agreementStrict: labelled > 0 ? strict / labelled : null,
		agreementGrace: labelled > 0 ? grace / labelled : null,
		falseWaiting,
		falseWaitingPer1000h: hours > 0 ? (falseWaiting / hours) * 1000 : null,
		unscoredWaitingEntries: unscored,
		waitingIntervals: intervals,
		missedWaiting: missed,
		missedWaitingShare: intervals > 0 ? missed / intervals : null,
		delay,
		confusion,
	};
}

export type TierReport = {
	tier: SessionTier;
	overall: Aggregate;
	byCli: Record<string, Aggregate>;
	byOrigin: Record<string, Aggregate>;
};

function groupBy<T>(
	items: readonly T[],
	key: (item: T) => string,
): Map<string, T[]> {
	const out = new Map<string, T[]>();
	for (const item of items) {
		const k = key(item);
		const list = out.get(k);
		if (list) list.push(item);
		else out.set(k, [item]);
	}
	return out;
}

const TIER_ORDER: readonly SessionTier[] = [
	"real-model",
	"scripted-model",
	"no-login",
];

/** One report per tier. There is deliberately no cross-tier total. */
export function aggregateByTier(scores: readonly SessionScore[]): TierReport[] {
	const tiers = groupBy(scores, (s) => s.tier);
	const out: TierReport[] = [];
	for (const tier of [...tiers.keys()].sort(
		(a, b) =>
			TIER_ORDER.indexOf(a as SessionTier) -
			TIER_ORDER.indexOf(b as SessionTier),
	)) {
		const list = tiers.get(tier) ?? [];
		const byCli: Record<string, Aggregate> = {};
		for (const [cli, l] of [...groupBy(list, (s) => s.cli)].sort()) {
			byCli[cli] = aggregate(l);
		}
		const byOrigin: Record<string, Aggregate> = {};
		for (const [origin, l] of [...groupBy(list, (s) => s.origin)].sort()) {
			byOrigin[origin] = aggregate(l);
		}
		out.push({
			tier: tier as SessionTier,
			overall: aggregate(list),
			byCli,
			byOrigin,
		});
	}
	return out;
}
