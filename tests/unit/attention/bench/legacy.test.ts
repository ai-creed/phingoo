// @vitest-environment node
import { describe, expect, it } from "vitest";
import type {
	CastEvent,
	SessionEvent,
} from "../../../../scripts/attention-bench/lib/format";
import {
	legacyTimeline,
	mapLegacyState,
} from "../../../../scripts/attention-bench/lib/legacy";

const START = 9_000_000;
const session = (cast: CastEvent[], events: SessionEvent[] = []) => ({
	cast,
	events,
	meta: { startedAtMs: START } as never,
	endSec: 20,
});
const states = (t: { t0: number; t1: number; state: string; rule: string }[]) =>
	t.map((s) => [s.t0, s.t1, s.state]);

const CAST: CastEvent[] = [
	[1, "o", "compiling the project\r\n"], // active
	[2, "i", "y"], // keystrokes are not classified
	[3, "o", "Do you want to proceed? (y/n)\r\n"], // waiting
	[5, "o", "running step 2\r\n"], // active
	[6, "o", "   \r\n"], // empty -> null, no change
	[8, "o", "error: boom\r\n"], // failed
	[10, "o", "all checks passed\r\n"], // ready
	[12, "o", "⏵⏵ accept edits on (shift+tab to cycle)"], // footer only -> null
];

describe("legacy baseline", () => {
	it("maps legacy states onto run states", () => {
		expect(mapLegacyState("active")).toBe("working");
		expect(mapLegacyState("ready")).toBe("done");
		expect(mapLegacyState("waiting")).toBe("waiting");
		expect(mapLegacyState("failed")).toBe("failed");
		expect(mapLegacyState("idle")).toBe("unknown");
		expect(mapLegacyState("stale")).toBe("unknown");
	});

	it("legacy-last follows the latest non-null classification", () => {
		const t = legacyTimeline(session(CAST), "legacy-last");
		expect(states(t)).toEqual([
			[0, 1, "unknown"],
			[1, 3, "working"],
			[3, 5, "waiting"],
			[5, 8, "working"],
			[8, 10, "failed"],
			[10, 20, "done"],
		]);
		expect(t[2].rule).toBe("legacy.waiting");
	});

	it("legacy-shipped keeps the highest-ranked reason, as the app does until the user visits", () => {
		expect(states(legacyTimeline(session(CAST), "legacy-shipped"))).toEqual([
			[0, 1, "unknown"],
			[1, 3, "working"],
			[3, 20, "waiting"],
		]);
		// Without a waiting chunk: failed outranks ready and active.
		const noWaiting = CAST.filter((c) => c[0] !== 3);
		expect(
			states(legacyTimeline(session(noWaiting), "legacy-shipped")),
		).toEqual([
			[0, 1, "unknown"],
			[1, 8, "working"],
			[8, 20, "failed"],
		]);
	});

	it("applies the exit lifecycle reason", () => {
		const exit = (code: number): SessionEvent => ({
			ts: START + 15_000,
			kind: "exit",
			name: "exit",
			data: { exitCode: code },
		});
		const working: CastEvent[] = [[1, "o", "building\r\n"]];
		for (const variant of ["legacy-last", "legacy-shipped"] as const) {
			expect(
				states(legacyTimeline(session(working, [exit(2)]), variant)),
			).toEqual([
				[0, 1, "unknown"],
				[1, 15, "working"],
				[15, 20, "failed"],
			]);
			// A clean exit with no "ready" verdict reports nothing new.
			expect(
				states(legacyTimeline(session(working, [exit(0)]), variant)),
			).toEqual([
				[0, 1, "unknown"],
				[1, 20, "working"],
			]);
		}
	});
});
