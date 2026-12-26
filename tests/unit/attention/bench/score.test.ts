// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { TruthSpan } from "../../../../scripts/attention-bench/lib/label";
import type { TimelineSpan } from "../../../../scripts/attention-bench/lib/replay";
import {
	aggregate,
	aggregateByTier,
	percentile,
	scoreSession,
} from "../../../../scripts/attention-bench/lib/score";

const META = {
	id: "s1",
	cli: "claude",
	cliVersion: "1.0.0",
	tier: "real-model" as const,
	origin: "phingoo" as const,
	durationSec: 100,
};

const truth = (...spans: [number, number, TruthSpan["state"]][]): TruthSpan[] =>
	spans.map(([t0, t1, state]) => ({
		t0,
		t1,
		state,
		basis: state === "unknown" ? "no-label" : "driver.test",
	}));
const det = (
	...spans: [number, number, TimelineSpan["state"]][]
): TimelineSpan[] =>
	spans.map(([t0, t1, state]) => ({ t0, t1, state, rule: `test.${state}` }));

describe("scoreSession", () => {
	it("measures strict agreement over labelled seconds only", () => {
		// 0-10 unlabelled; working 10-60; done 60-100.
		const s = scoreSession(
			META,
			truth([0, 10, "unknown"], [10, 60, "working"], [60, 100, "done"]),
			// Detector is wrong for 5 s at the start of working and 10 s into done.
			det([0, 15, "unknown"], [15, 70, "working"], [70, 100, "done"]),
		);
		expect(s.labelledSec).toBe(90);
		expect(s.agreeStrictSec).toBe(75);
		expect(s.confusion.working.unknown).toBe(5);
		expect(s.confusion.working.working).toBe(45);
		expect(s.confusion.done.working).toBe(10);
		expect(s.confusion.done.done).toBe(30);
		expect(aggregate([s]).agreementStrict).toBeCloseTo(75 / 90, 12);
	});

	it("forgives only the first 2 s after each true transition in the grace number", () => {
		const s = scoreSession(
			META,
			truth([0, 10, "unknown"], [10, 60, "working"], [60, 100, "done"]),
			det([0, 15, "unknown"], [15, 70, "working"], [70, 100, "done"]),
		);
		// 5 s late into working -> 2 forgiven; 10 s late into done -> 2 forgiven.
		expect(s.agreeGraceSec).toBe(75 + 2 + 2);
		const a = aggregate([s]);
		expect(a.agreementGrace).toBeCloseTo(79 / 90, 12);
		expect(a.agreementStrict).toBeLessThan(a.agreementGrace ?? 0);
	});

	it("does not forgive a disagreement outside the grace window", () => {
		const s = scoreSession(
			META,
			truth([0, 100, "working"]),
			det([0, 50, "working"], [50, 51, "done"], [51, 100, "working"]),
		);
		expect(s.agreeStrictSec).toBe(99);
		expect(s.agreeGraceSec).toBe(99);
		expect(s.disagreements).toEqual([
			{
				t0: 50,
				t1: 51,
				truth: "working",
				detected: "done",
				rule: "test.done",
				basis: "driver.test",
			},
		]);
	});

	it("counts a false 'needs you' when no true waiting is within 2 s of the detector's transition", () => {
		const t = truth(
			[0, 20, "working"],
			[20, 30, "waiting"],
			[30, 100, "working"],
		);
		// 18.5: 1.5 s early -> fine. 33: 3 s after waiting ended -> false.
		// 60: nowhere near -> false. 32 (exactly 2 s after) -> fine.
		const s = scoreSession(
			META,
			t,
			det(
				[0, 18.5, "working"],
				[18.5, 30, "waiting"],
				[30, 32, "working"],
				[32, 32.5, "waiting"],
				[32.5, 33, "working"],
				[33, 34, "waiting"],
				[34, 60, "working"],
				[60, 61, "waiting"],
				[61, 100, "working"],
			),
		);
		expect(s.falseWaiting).toBe(2);
		expect(s.falseWaitingAt).toEqual([33, 60]);
		const a = aggregate([s]);
		// 2 false alarms in 100 labelled seconds.
		expect(a.falseWaitingPer1000h).toBeCloseTo((2 / (100 / 3600)) * 1000, 6);
	});

	it("does not score a waiting entry that falls in unlabelled time", () => {
		const s = scoreSession(
			META,
			truth([0, 50, "unknown"], [50, 100, "working"]),
			det([0, 10, "unknown"], [10, 20, "waiting"], [20, 100, "working"]),
		);
		expect(s.falseWaiting).toBe(0);
		expect(s.unscoredWaitingEntries).toBe(1);
	});

	it("counts missed waiting over true waiting intervals of at least 1 s", () => {
		const s = scoreSession(
			META,
			truth(
				[0, 10, "working"],
				[10, 20, "waiting"], // caught late
				[20, 30, "working"],
				[30, 30.5, "waiting"], // shorter than 1 s: not counted
				[30.5, 40, "working"],
				[40, 50, "waiting"], // never caught
				[50, 100, "done"],
			),
			det(
				[0, 18, "working"],
				[18, 20, "waiting"],
				[20, 50, "working"],
				[50, 100, "done"],
			),
		);
		expect(s.waitingIntervals).toBe(2);
		expect(s.missedWaiting).toBe(1);
		expect(aggregate([s]).missedWaitingShare).toBe(0.5);
	});

	it("measures the delay of each true transition, null when never matched", () => {
		const s = scoreSession(
			META,
			truth(
				[0, 5, "unknown"],
				[5, 20, "working"],
				[20, 40, "waiting"],
				[40, 60, "working"],
				[60, 100, "done"],
			),
			det(
				[0, 6, "unknown"],
				[6, 21.5, "working"],
				[21.5, 60.25, "waiting"], // never returns to working in 40-60
				[60.25, 100, "done"],
			),
		);
		expect(s.transitions).toEqual([
			{ at: 5, to: "working", delaySec: 1 },
			{ at: 20, to: "waiting", delaySec: 1.5 },
			{ at: 40, to: "working", delaySec: null },
			{ at: 60, to: "done", delaySec: 0.25 },
		]);
		const a = aggregate([s]);
		expect(a.delay.all.transitions).toBe(4);
		expect(a.delay.all.unmatched).toBe(1);
		// matched delays sorted: 0.25, 1, 1.5 -> nearest rank p50 = 1, p95 = 1.5
		expect(a.delay.all.medianSec).toBe(1);
		expect(a.delay.all.p95Sec).toBe(1.5);
		// With the unmatched one counted as "never", p95 of 4 values is never.
		expect(a.delay.all.p95InclUnmatchedSec).toBeNull();
		expect(a.delay.working.unmatched).toBe(1);
		expect(a.delay.waiting.medianSec).toBe(1.5);
	});

	it("reports zero delay when the detector is already in the new state", () => {
		const s = scoreSession(
			META,
			truth([0, 10, "working"], [10, 20, "done"]),
			det([0, 8, "working"], [8, 20, "done"]),
		);
		expect(s.transitions[1]).toEqual({ at: 10, to: "done", delaySec: 0 });
	});

	it("treats a detector timeline that stops early as unknown", () => {
		const s = scoreSession(
			META,
			truth([0, 10, "working"]),
			det([0, 4, "working"]),
		);
		expect(s.agreeStrictSec).toBe(4);
		expect(s.confusion.working.unknown).toBe(6);
	});

	it("tracks screen-derived label time separately", () => {
		const s = scoreSession(
			META,
			[
				{ t0: 0, t1: 10, state: "working", basis: "hook.PreToolUse" },
				{ t0: 10, t1: 40, state: "done", basis: "screen.idle-prompt" },
			],
			det([0, 40, "working"]),
		);
		expect(s.screenLabelledSec).toBe(30);
		expect(aggregate([s]).screenLabelledShare).toBe(0.75);
	});
});

describe("percentile", () => {
	it("uses the nearest-rank definition", () => {
		const v = Array.from({ length: 100 }, (_, i) => i + 1);
		expect(percentile(v, 0.5)).toBe(50);
		expect(percentile(v, 0.95)).toBe(95);
		expect(percentile([3, 1, 2], 0.5)).toBe(2);
		expect(percentile([7], 0.95)).toBe(7);
		expect(percentile([], 0.5)).toBeNull();
	});
});

describe("aggregateByTier", () => {
	it("never mixes tiers and splits each tier by CLI and origin", () => {
		const t = truth([0, 100, "working"]);
		const good = det([0, 100, "working"]);
		const bad = det([0, 100, "done"]);
		const scores = [
			scoreSession({ ...META, id: "a" }, t, good),
			scoreSession(
				{ ...META, id: "b", cli: "codex", origin: "external" },
				t,
				bad,
			),
			scoreSession({ ...META, id: "c", tier: "scripted-model" }, t, bad),
		];
		const tiers = aggregateByTier(scores);
		expect(tiers.map((x) => x.tier)).toEqual(["real-model", "scripted-model"]);
		expect(tiers[0].overall.sessions).toBe(2);
		expect(tiers[0].overall.agreementStrict).toBe(0.5);
		expect(tiers[0].overall.agentHours).toBeCloseTo(200 / 3600, 12);
		expect(tiers[0].byCli.claude.agreementStrict).toBe(1);
		expect(tiers[0].byCli.codex.agreementStrict).toBe(0);
		expect(tiers[0].byOrigin.external.sessions).toBe(1);
		expect(tiers[1].overall.agreementStrict).toBe(0);
	});
});
