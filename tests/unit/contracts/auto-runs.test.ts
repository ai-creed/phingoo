import { describe, expect, it } from "vitest";
import * as contract from "../../../shared/contracts/auto-runs.js";

const {
	AutoRunIdSchema,
	AutoRunTokenSchema,
	AutoRunTurnRequestSchema,
	AutoRunViewSchema,
} = contract;

const runId = "ar_20261209170705_e2aee85c";
const turnId = "t-41";

describe("auto-run IPC inputs", () => {
	it("rejects every path-shaped request", () => {
		for (const bad of ["/etc/passwd", "../x", "a/b", "--before", ""]) {
			expect(AutoRunIdSchema.safeParse(bad).success).toBe(false);
			expect(AutoRunTokenSchema.safeParse(bad).success).toBe(false);
			expect(
				AutoRunViewSchema.safeParse({ visible: true, runId: bad }).success,
			).toBe(false);
			for (const request of [
				{ runId: bad, turnId, before: null },
				{ runId, turnId: bad, before: null },
				{ runId, turnId, before: bad },
			]) {
				expect(AutoRunTurnRequestSchema.safeParse(request).success).toBe(false);
			}
		}
		expect(AutoRunIdSchema.safeParse(runId).success).toBe(true);
		expect(
			AutoRunTokenSchema.safeParse("c1734000000000.12.ab-c.0123456789ab")
				.success,
		).toBe(true);
	});

	it("bounds a turn id or cursor at 200 characters", () => {
		expect(AutoRunTokenSchema.safeParse("a".repeat(200)).success).toBe(true);
		expect(AutoRunTokenSchema.safeParse("a".repeat(201)).success).toBe(false);
	});

	it("accepts a view with no open run", () => {
		expect(AutoRunViewSchema.parse({ visible: false, runId: null })).toEqual({
			visible: false,
			runId: null,
		});
	});
});

describe("auto-run channels", () => {
	it("names one distinct channel per method and event", () => {
		const channels = Object.entries(contract)
			.filter(([name]) => name.startsWith("AUTO_RUNS_"))
			.map(([, channel]) => channel);
		expect([...channels].sort()).toEqual(
			[
				"getState",
				"refresh",
				"setView",
				"retryRun",
				"readTurn",
				"openRun",
				"jump",
				"onState",
				"onRunDetail",
				"onPeek",
				"onJump",
			]
				.map((name) => `autoRuns:${name}`)
				.sort(),
		);
	});
});
