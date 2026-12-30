import { describe, expect, it } from "vitest";

import {
	associateReport,
	type TurnRange,
} from "../../../../scripts/attention-eval/lib/associate";

const turn = (o: Partial<TurnRange> = {}): TurnRange => ({
	conversationId: "a",
	turn: 1,
	startMs: 0,
	endMs: 60_000,
	statusCalls: [{ state: "ready", atMs: 30_000 }],
	...o,
});
const report = { state: "ready", atMs: 30_200 };

describe("associateReport", () => {
	it("associates a report only with a single matching turn", () => {
		const turnA = turn();
		const withTheSameCall = turn({ conversationId: "b", startMs: 10_000 });
		const withoutTheCall = turn({ conversationId: "c", statusCalls: [] });

		expect(associateReport(report, [turnA])).toBe(turnA);
		expect(associateReport(report, [turnA, withoutTheCall])).toBe(turnA);
		expect(associateReport(report, [turnA, withTheSameCall])).toBeNull();
		expect(associateReport(report, [withoutTheCall])).toBeNull();
		expect(associateReport(report, [])).toBeNull();
	});

	it("needs the same state, close in time, inside the turn", () => {
		const call = (state: string, atMs: number) =>
			turn({ statusCalls: [{ state, atMs }] });

		expect(associateReport(report, [call("waiting", 30_000)])).toBeNull();
		expect(associateReport(report, [call("ready", 25_200)])).not.toBeNull();
		expect(associateReport(report, [call("ready", 25_199)])).toBeNull();
		expect(associateReport(report, [turn({ endMs: 30_100 })])).toBeNull();
		expect(associateReport(report, [turn({ startMs: 30_300 })])).toBeNull();
	});
});
