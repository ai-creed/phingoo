import { describe, expect, it } from "vitest";
import { positionOf } from "../../../../src/features/auto-runs/logic/position";
import { makeRow } from "../../plugins/helpers/make-auto-run-json";

describe("positionOf", () => {
	it.each([
		[
			{ done: 60, total: 66, current: "61" },
			1,
			"plan execution · task 61 of 66",
			"plan execution · task 61/66",
		],
		[
			{ done: 3, total: 9, current: "3b" },
			1,
			"plan execution · task 3b of 9",
			"plan execution · task 3b/9",
		],
		[
			{ done: 1, total: 2, current: null },
			1,
			"plan execution · 1 of 2 tasks done",
			"plan execution · 1/2 done",
		],
		[
			{ done: 0, total: 0, current: null },
			3,
			"plan execution · round 3",
			"plan execution · round 3",
		],
		[null, 3, "plan execution · round 3", "plan execution · round 3"],
		[null, null, "plan execution", "plan execution"],
	])("position table: %o, round %s", (progress, round, row, card) => {
		const { run } = makeRow({ run: { progress, round } });
		expect(positionOf(run)).toEqual({ row, card });
	});

	it("a null phase is not started", () => {
		const { run } = makeRow({ run: { phase: null } });
		expect(positionOf(run)).toEqual({
			row: "not started",
			card: "not started",
		});
	});
});
