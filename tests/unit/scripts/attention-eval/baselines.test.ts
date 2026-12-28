import { describe, expect, it } from "vitest";

import { regexEntries } from "../../../../scripts/attention-eval/lib/baselines";
import { exit, session } from "./make-session";

const states = (...args: Parameters<typeof regexEntries>) =>
	regexEntries(...args).map((e) => [e.capability, e.atMs]);

describe("regexEntries", () => {
	it("scores both regex variants on the same recording", () => {
		const s = session({
			cast: [
				[1, "o", "Continue? [y/N]"],
				[2, "o", "still going"],
			],
		});
		expect(regexEntries(s, "regex-shipped")).toEqual([
			{
				sessionId: "session-1",
				turn: null,
				capability: "waiting",
				atMs: 1_000,
				rule: "regex.waiting",
			},
		]);
		expect(states(s, "regex-last-only")).toEqual([
			["waiting", 1_000],
			["working", 2_000],
		]);
	});

	it("maps every classification and ignores typed keys and blank output", () => {
		const s = session({
			cast: [
				[1, "i", "Continue? [y/N]"],
				[2, "o", "   "],
				[3, "o", "compiling"],
				[4, "o", "all checks passed"],
				[5, "o", "Error: boom"],
			],
		});
		expect(states(s, "regex-last-only")).toEqual([
			["working", 3_000],
			["ready", 4_000],
			["failed", 5_000],
		]);
	});

	it("adds the lifecycle reason on exit as the app does", () => {
		const failed = session({
			cast: [[1, "o", "compiling"]],
			events: [exit(2_000, 1)],
		});
		for (const variant of ["regex-shipped", "regex-last-only"] as const) {
			expect(states(failed, variant)).toEqual([
				["working", 1_000],
				["failed", 2_000],
			]);
		}
		// A waiting terminal reason outranks the lifecycle failure.
		const waiting = session({
			cast: [[1, "o", "Continue? [y/N]"]],
			events: [exit(2_000, 1)],
		});
		expect(states(waiting, "regex-shipped")).toEqual([["waiting", 1_000]]);
		expect(states(waiting, "regex-last-only")).toEqual([
			["waiting", 1_000],
			["failed", 2_000],
		]);
	});
});
