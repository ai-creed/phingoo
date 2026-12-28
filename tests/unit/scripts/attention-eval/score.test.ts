import { describe, expect, it } from "vitest";

import type { PredictedEntry } from "../../../../scripts/attention-eval/lib/replay";
import {
	type ReferenceEvent,
	type ScoreInput,
	scoreCapability,
	timeAgreement,
} from "../../../../scripts/attention-eval/lib/score";

function reference(o: Partial<ReferenceEvent> = {}): ReferenceEvent {
	return {
		caseId: "s#1",
		sessionId: "s",
		turn: 1,
		capability: "working",
		startMs: 1_000,
		endMs: 5_000,
		onset: "reliable",
		...o,
	};
}

function entry(
	atMs: number | null,
	o: Partial<PredictedEntry> = {},
): PredictedEntry {
	return {
		sessionId: "s",
		turn: 1,
		capability: "working",
		atMs,
		rule: "rule",
		...o,
	};
}

function score(o: Partial<ScoreInput> = {}) {
	return scoreCapability({
		capability: "working",
		references: [reference()],
		entries: [],
		labelled: [{ sessionId: "s", startMs: 0, endMs: 10_000 }],
		uncertain: 0,
		unlabelled: 0,
		...o,
	});
}

describe("scoreCapability", () => {
	it("matches the first entry inside the interval", () => {
		expect(score({ entries: [entry(1_350)] })).toEqual({
			labelled: 1,
			predicted: 1,
			truePositives: 1,
			falsePositives: 0,
			misses: 0,
			abstentions: 0,
			uncertain: 0,
			unlabelled: 0,
			unscoredPredictions: 0,
			coverageMs: 10_000,
			precision: 1,
			recall: 1,
			p95DelayMs: 350,
			timedMatches: 1,
			untimedMatches: 0,
			missedCaseIds: [],
		});
	});

	it("an entry exactly at the start matches with zero delay", () => {
		expect(score({ entries: [entry(1_000)] })).toMatchObject({
			truePositives: 1,
			p95DelayMs: 0,
		});
	});

	it("an entry at the end boundary does not match", () => {
		expect(score({ entries: [entry(5_000)] })).toMatchObject({
			truePositives: 0,
			falsePositives: 1,
			misses: 1,
			abstentions: 1,
			missedCaseIds: ["s#1"],
		});
	});

	it("an early prediction is a false positive and a miss", () => {
		expect(score({ entries: [entry(900)] })).toMatchObject({
			truePositives: 0,
			falsePositives: 1,
			misses: 1,
			abstentions: 0,
		});
	});

	it("a re-entry is an extra prediction", () => {
		expect(score({ entries: [entry(3_000), entry(1_350)] })).toMatchObject({
			truePositives: 1,
			predicted: 2,
			falsePositives: 1,
			p95DelayMs: 350,
		});
	});

	it("an abstention is a miss", () => {
		const entries = [
			entry(500, { capability: "unknown" }),
			entry(2_000, { capability: "turn-end" }),
		];
		expect(score({ entries })).toMatchObject({
			misses: 1,
			abstentions: 1,
			predicted: 0,
		});
		expect(score()).toMatchObject({ misses: 1, abstentions: 1 });
		const other = [entry(2_000, { capability: "ready" })];
		expect(score({ entries: other })).toMatchObject({ abstentions: 0 });
	});

	it("unlabelled spans are counted but not scored", () => {
		expect(
			score({
				entries: [entry(7_000)],
				labelled: [{ sessionId: "s", startMs: 0, endMs: 5_000 }],
				uncertain: 2,
				unlabelled: 3,
			}),
		).toMatchObject({
			predicted: 0,
			unscoredPredictions: 1,
			uncertain: 2,
			unlabelled: 3,
			coverageMs: 5_000,
			precision: null,
		});
	});

	it("scores entries, not seconds", () => {
		const references = [
			reference({ caseId: "s#1", startMs: 0, endMs: 1_000 }),
			reference({ caseId: "s#2", startMs: 2_000, endMs: 3_602_000 }),
		];
		expect(score({ references, entries: [entry(100)] })).toMatchObject({
			labelled: 2,
			recall: 0.5,
			missedCaseIds: ["s#2"],
		});
	});

	it("keeps sessions and capabilities apart", () => {
		const references = [
			reference(),
			reference({ caseId: "s#2", capability: "failed" }),
		];
		const entries = [entry(1_100, { sessionId: "other" })];
		expect(score({ references, entries })).toMatchObject({
			labelled: 1,
			truePositives: 0,
			unscoredPredictions: 1,
		});
	});

	it("untimed references still count", () => {
		const references = [
			reference({ startMs: null, endMs: null, onset: "none" }),
			reference({
				caseId: "s#2",
				startMs: null,
				endMs: null,
				onset: "none",
			}),
		];
		const entries = [
			entry(null, { caseId: "s#1" }),
			entry(null, { caseId: "s#1" }),
		];
		expect(score({ references, entries, labelled: [] })).toMatchObject({
			labelled: 2,
			predicted: 2,
			truePositives: 1,
			falsePositives: 1,
			misses: 1,
			abstentions: 1,
			timedMatches: 0,
			untimedMatches: 1,
			p95DelayMs: null,
			missedCaseIds: ["s#2"],
		});
	});

	it("nearest-rank p95 and missing timing", () => {
		const references = Array.from({ length: 21 }, (_, i) =>
			reference({
				caseId: `s#${i}`,
				startMs: i * 100,
				endMs: i * 100 + 90,
				onset: i === 20 ? "unreliable" : "reliable",
			}),
		);
		const entries = references.map((r, i) =>
			entry((r.startMs as number) + (i === 20 ? 80 : i + 1)),
		);
		expect(score({ references, entries })).toMatchObject({
			truePositives: 21,
			p95DelayMs: 19,
			timedMatches: 20,
			untimedMatches: 1,
		});
	});

	it("lists missed case ids in order", () => {
		const references = [
			reference({ caseId: "b", startMs: 6_000, endMs: 7_000 }),
			reference({ caseId: "a" }),
		];
		expect(score({ references }).missedCaseIds).toEqual(["a", "b"]);
	});
});

describe("timeAgreement", () => {
	const span = (startMs: number, endMs: number, state: string) => ({
		sessionId: "s",
		startMs,
		endMs,
		state,
	});

	it("weighs the held state by the labelled time it agrees with", () => {
		const spans = [
			span(0, 1_000, "unknown"),
			span(1_000, 3_000, "working"),
			span(3_000, 4_000, "waiting"),
			span(4_000, 6_000, "done"),
			span(6_000, 7_000, "failed"),
		];
		const entries = [
			entry(1_500),
			entry(3_200, { capability: "explicit-waiting" }),
			entry(4_100, { capability: "turn-end" }),
			entry(5_000, { capability: "unknown" }),
			entry(5_500, { capability: "ready" }),
			entry(6_500, { capability: "failed" }),
			entry(100, { sessionId: "other", capability: "failed" }),
		];
		// 1,500 working + 800 waiting + 900 and 500 done + 500 failed.
		expect(timeAgreement(spans, entries)).toEqual({
			agreeingMs: 4_200,
			labelledMs: 6_000,
		});
	});

	it("counts idle and exit readings as agreeing with done", () => {
		const at = (atMs: number, rule: string) =>
			entry(atMs, { capability: "unknown", rule });
		const done = [span(0, 6_000, "done")];
		const entries = [
			at(0, "claude.idle-prompt"),
			at(1_000, "codex.idle-composer"),
			at(2_000, "claude.exited"),
			at(3_000, "codex.exited"),
			at(4_000, "terminal.exit"),
			at(5_000, "claude.unrecognized"),
		];

		expect(timeAgreement(done, entries).agreeingMs).toBe(5_000);
		for (const state of ["working", "waiting", "failed"]) {
			expect(timeAgreement([span(0, 6_000, state)], entries).agreeingMs).toBe(
				0,
			);
		}
	});

	it("takes either kind of wait for a wait, and ready or asking for done", () => {
		const spans = [span(0, 1_000, "waiting"), span(1_000, 2_000, "done")];
		for (const capability of ["waiting", "conversational-waiting"] as const) {
			const entries = [entry(0, { capability })];
			expect(timeAgreement(spans, entries).agreeingMs).toBe(
				capability === "waiting" ? 1_000 : 2_000,
			);
		}
	});
});
