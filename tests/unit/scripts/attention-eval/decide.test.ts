import { describe, expect, it } from "vitest";

import {
	decide,
	MINIMUM_EVIDENCE,
} from "../../../../scripts/attention-eval/lib/decide";
import type { CapabilityScore } from "../../../../scripts/attention-eval/lib/score";

const pass: CapabilityScore = {
	labelled: 200,
	predicted: 200,
	truePositives: 199,
	falsePositives: 1,
	misses: 1,
	abstentions: 0,
	uncertain: 0,
	unlabelled: 0,
	unscoredPredictions: 0,
	coverageMs: 1,
	precision: 199 / 200,
	recall: 199 / 200,
	p95DelayMs: 1_999,
	timedMatches: 199,
	untimedMatches: 0,
	missedCaseIds: [],
};

const M = { minimum: 100, runtimeModelTokens: 0 };

function withRatio(
	metric: "precision" | "recall",
	hits: number,
	of: number,
): CapabilityScore {
	const counts =
		metric === "precision"
			? { predicted: of, labelled: hits }
			: { labelled: of, predicted: hits };
	return {
		...pass,
		...counts,
		truePositives: hits,
		timedMatches: hits,
		precision: hits / counts.predicted,
		recall: hits / counts.labelled,
	};
}

describe("decide", () => {
	it("99/100 fails and 199/200 passes", () => {
		const low = { ...M, minimum: 1 };
		for (const metric of ["precision", "recall"] as const) {
			expect(decide(withRatio(metric, 99, 100), low)).toBe("below threshold");
			expect(decide(withRatio(metric, 199, 200), low)).toBe("eligible");
		}
	});

	it("p95 of 2,000 ms fails and 1,999 ms passes", () => {
		expect(decide({ ...pass, p95DelayMs: 2_000 }, M)).toBe("below threshold");
		expect(decide(pass, M)).toBe("eligible");
	});

	it("one runtime token fails the row", () => {
		expect(decide(pass, { minimum: 100, runtimeModelTokens: 1 })).toBe(
			"below threshold",
		);
	});

	it("missing evidence never qualifies", () => {
		const noReferences = {
			...pass,
			labelled: 0,
			predicted: 0,
			truePositives: 0,
			recall: null,
			precision: null,
			p95DelayMs: null,
		};
		const noPredictions = {
			...noReferences,
			labelled: 0,
		};
		for (const s of [
			noReferences,
			noPredictions,
			{ ...pass, p95DelayMs: null },
			{ ...pass, untimedMatches: 1 },
		]) {
			expect(decide(s, M)).toBe("insufficient evidence");
		}
		expect(decide(pass, { minimum: 1_000, runtimeModelTokens: 0 })).toBe(
			"insufficient evidence",
		);
	});

	it("a measured failure wins over missing evidence", () => {
		expect(
			decide(withRatio("recall", 1, 2), {
				minimum: undefined,
				runtimeModelTokens: 0,
			}),
		).toBe("below threshold");
	});

	it("a passing row without a minimum is insufficient", () => {
		expect(decide(pass, { minimum: undefined, runtimeModelTokens: 0 })).toBe(
			"insufficient evidence",
		);
		expect(MINIMUM_EVIDENCE).toEqual({});
	});
});
