import { describe, expect, it } from "vitest";
import { watchedBy } from "../../../../src/features/auto-runs/logic/watched-by";
import { makeRow } from "../../plugins/helpers/make-auto-run-json";

describe("watchedBy", () => {
	it("names the supervisor of a live run", () => {
		expect(watchedBy(makeRow({ supervisorName: "x · claude" }))).toEqual({
			kind: "supervisor",
			text: "x · claude",
		});
	});

	it("says nobody is watching a live run with no supervisor", () => {
		expect(watchedBy(makeRow({ run: { supervisor: null } }))).toEqual({
			kind: "nobody",
			text: "nobody is watching",
		});
	});

	it("names who started an ended run", () => {
		const row = makeRow({
			run: { state: "done" },
			startedByName: "x · claude",
		});
		expect(watchedBy(row)).toEqual({
			kind: "starter",
			text: "x · claude started it",
		});
	});

	it("shows a dash for an ended run nobody is known to have started", () => {
		const row = makeRow({ run: { state: "canceled", startedBy: null } });
		expect(watchedBy(row)).toEqual({ kind: "none", text: "–" });
	});
});
