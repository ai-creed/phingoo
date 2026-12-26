import { describe, expect, it } from "vitest";
import {
	gapMinutes,
	newestTurnOf,
} from "../../../../src/features/auto-runs/logic/timeline";
import { makeRun, makeShow } from "../../plugins/helpers/make-auto-run-json";

const entryAt = (at: string) => ({
	at,
	actor: "claude",
	kind: "message",
	text: "",
});

describe("gapMinutes", () => {
	const older = entryAt("2026-12-09T18:00:00.000Z");

	it.each([
		["2026-12-09T18:00:00.000Z", null],
		["2026-12-09T18:05:00.000Z", null],
		["2026-12-09T18:05:01.000Z", 5],
		["2026-12-09T19:12:00.000Z", 72],
	])("gap rows: up to %s", (at, minutes) => {
		expect(gapMinutes(entryAt(at), older)).toBe(minutes);
	});
});

describe("newestTurnOf", () => {
	const [phase] = makeShow(makeRun()).phases;
	const [turn] = phase.turns;
	const between = { ...turn, id: "between", agent: "ai-whisper" };

	it("newestTurnOf skips ai-whisper unless it is alone", () => {
		const older = { ...turn, id: "older" };
		expect(newestTurnOf({ ...phase, turns: [between, turn, older] })).toBe(
			turn.id,
		);
		expect(newestTurnOf({ ...phase, turns: [between] })).toBe("between");
		expect(newestTurnOf({ ...phase, turns: [] })).toBeNull();
	});
});
