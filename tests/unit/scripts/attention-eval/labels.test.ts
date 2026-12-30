import { describe, expect, it } from "vitest";

import { deriveLabels } from "../../../../scripts/attention-eval/lib/labels";
import { exit, label, session, STARTED_AT_MS } from "./make-session";

const spans = (events: ReturnType<typeof label>[]) =>
	deriveLabels(session({ events })).spans;

describe("deriveLabels", () => {
	it("holds each label until the next one, unknown before the first", () => {
		expect(
			spans([
				label(3_000, "waiting", "hook.PermissionRequest"),
				label(1_000, "working", "driver.submit-prompt"),
				label(2_000, "working", "hook.UserPromptSubmit"),
			]),
		).toEqual([
			{ startMs: 0, endMs: 1_000, state: "unknown", basis: "no-label" },
			{
				startMs: 1_000,
				endMs: 3_000,
				state: "working",
				basis: "driver.submit-prompt",
			},
			{
				startMs: 3_000,
				endMs: 10_000,
				state: "waiting",
				basis: "hook.PermissionRequest",
			},
		]);
	});

	it("lets the later of two labels at one instant win", () => {
		expect(
			spans([
				label(0, "working", "a"),
				label(2_000, "waiting", "b"),
				label(2_000, "working", "c"),
			]),
		).toEqual([{ startMs: 0, endMs: 10_000, state: "working", basis: "a" }]);
	});

	it("ends in done or failed at the exit, under the basis exit", () => {
		expect(spans([label(0, "working", "a"), exit(4_000, 0)])[1]).toEqual({
			startMs: 4_000,
			endMs: 10_000,
			state: "done",
			basis: "exit",
		});
		expect(spans([label(0, "working", "a"), exit(4_000, 1)])[1]).toMatchObject({
			state: "failed",
			basis: "exit",
		});
	});

	it("ignores an exit after the recorder stopped knowing, or without a code", () => {
		expect(
			spans([label(0, "unknown", "driver.end"), exit(4_000, 129)]),
		).toEqual([
			// The repeated state opens no new span, so the first basis stands.
			{ startMs: 0, endMs: 10_000, state: "unknown", basis: "no-label" },
		]);
		expect(spans([label(0, "working", "a"), exit(4_000, null)])).toEqual([
			{ startMs: 0, endMs: 10_000, state: "working", basis: "a" },
		]);
	});

	it("keeps an exit at the very end of the recording", () => {
		expect(spans([label(0, "working", "a"), exit(10_000, 1)])).toEqual([
			{ startMs: 0, endMs: 10_000, state: "working", basis: "a" },
			{ startMs: 10_000, endMs: 10_000, state: "failed", basis: "exit" },
		]);
		// The recorder can note the exit after the last recorded output.
		expect(spans([label(0, "working", "a"), exit(12_000, 1)])[1]).toMatchObject(
			{ startMs: 10_000, state: "failed", basis: "exit" },
		);
	});

	it("stops knowing the state at a malformed label", () => {
		expect(
			spans([
				label(0, "working", "a"),
				label(2_000, "secret-state", "b"),
				label(5_000, "waiting", "c"),
			]),
		).toEqual([
			{ startMs: 0, endMs: 2_000, state: "working", basis: "a" },
			{
				startMs: 2_000,
				endMs: 5_000,
				state: "unknown",
				basis: "invalid-label",
			},
			{ startMs: 5_000, endMs: 10_000, state: "waiting", basis: "c" },
		]);
		expect(spans([label(0, "waiting", ""), exit(4_000, 1)])[1]).toMatchObject({
			state: "failed",
			basis: "exit",
		});
	});

	it("reports a malformed label without repeating its content", () => {
		const events = [
			label(1_000, "secret-state", "a"),
			label(2_000, "waiting", ""),
		];
		expect(deriveLabels(session({ events }))).toEqual({
			spans: [
				{ startMs: 0, endMs: 10_000, state: "unknown", basis: "no-label" },
			],
			problems: [
				`label with an invalid state at ${1_000} ms`,
				`label without a basis at ${2_000} ms`,
			],
		});
		expect(events[0].ts).toBe(STARTED_AT_MS + 1_000);
	});
});
