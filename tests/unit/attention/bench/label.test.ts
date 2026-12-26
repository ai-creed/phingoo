// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { SessionEvent } from "../../../../scripts/attention-bench/lib/format";
import { deriveLabels } from "../../../../scripts/attention-bench/lib/label";

const START = 1_000_000;
const meta = { startedAtMs: START };
const label = (
	sec: number,
	state: string,
	basis = "driver.test",
): SessionEvent => ({
	ts: START + sec * 1000,
	kind: "driver",
	name: "label",
	data: { state, basis },
});
const exit = (sec: number, exitCode: number | null): SessionEvent => ({
	ts: START + sec * 1000,
	kind: "exit",
	name: "exit",
	data: { exitCode },
});

describe("deriveLabels", () => {
	it("is unknown before the first label and holds each label until the next", () => {
		const { spans, problems } = deriveLabels(
			[
				label(2, "done", "hook.SessionStart"),
				label(5, "working", "driver.submit-prompt"),
				label(9.5, "waiting", "hook.Notification.permission_prompt"),
				label(12, "working", "driver.pressed-enter-on-permission"),
				label(20, "done", "hook.Stop"),
			],
			meta,
			30,
		);
		expect(problems).toEqual([]);
		expect(spans).toEqual([
			{ t0: 0, t1: 2, state: "unknown", basis: "no-label" },
			{ t0: 2, t1: 5, state: "done", basis: "hook.SessionStart" },
			{ t0: 5, t1: 9.5, state: "working", basis: "driver.submit-prompt" },
			{
				t0: 9.5,
				t1: 12,
				state: "waiting",
				basis: "hook.Notification.permission_prompt",
			},
			{
				t0: 12,
				t1: 20,
				state: "working",
				basis: "driver.pressed-enter-on-permission",
			},
			{ t0: 20, t1: 30, state: "done", basis: "hook.Stop" },
		]);
	});

	it("ignores every event that is not a label or an exit", () => {
		const { spans } = deriveLabels(
			[
				{ ts: START + 1000, kind: "hook", name: "Stop", data: {} },
				{ ts: START + 2000, kind: "model", name: "request", data: {} },
				{
					ts: START + 3000,
					kind: "driver",
					name: "step",
					data: { state: "done" },
				},
			],
			meta,
			10,
		);
		expect(spans).toEqual([
			{ t0: 0, t1: 10, state: "unknown", basis: "no-label" },
		]);
	});

	it("accepts label lines written by hooks or the model server, in any file order", () => {
		const { spans } = deriveLabels(
			[
				{ ...label(6, "done", "model.response-end"), kind: "model" },
				{ ...label(1, "working", "hook.UserPromptSubmit"), kind: "hook" },
			],
			meta,
			10,
		);
		expect(spans.map((s) => [s.t0, s.state])).toEqual([
			[0, "unknown"],
			[1, "working"],
			[6, "done"],
		]);
	});

	it("merges repeated labels of the same state and keeps the first basis", () => {
		const { spans } = deriveLabels(
			[
				label(1, "working", "a"),
				label(2, "working", "b"),
				label(3, "done", "c"),
			],
			meta,
			5,
		);
		expect(spans).toEqual([
			{ t0: 0, t1: 1, state: "unknown", basis: "no-label" },
			{ t0: 1, t1: 3, state: "working", basis: "a" },
			{ t0: 3, t1: 5, state: "done", basis: "c" },
		]);
	});

	it("turns an exit into done or failed for the rest of the recording", () => {
		expect(
			deriveLabels([label(1, "working"), exit(4, 0)], meta, 5).spans.at(-1),
		).toEqual({ t0: 4, t1: 5, state: "done", basis: "exit" });
		expect(
			deriveLabels([label(1, "working"), exit(4, 2)], meta, 5).spans.at(-1),
		).toEqual({ t0: 4, t1: 5, state: "failed", basis: "exit" });
		// exitCode null (killed, code not known) changes nothing.
		expect(
			deriveLabels([label(1, "working"), exit(4, null)], meta, 5).spans.at(-1),
		).toEqual({ t0: 1, t1: 5, state: "working", basis: "driver.test" });
	});

	it("keeps an explicit unknown through the recorder's kill", () => {
		const { spans } = deriveLabels(
			[label(1, "done"), label(3, "unknown", "driver.end"), exit(3.2, 1)],
			meta,
			4,
		);
		expect(spans).toEqual([
			{ t0: 0, t1: 1, state: "unknown", basis: "no-label" },
			{ t0: 1, t1: 3, state: "done", basis: "driver.test" },
			{ t0: 3, t1: 4, state: "unknown", basis: "driver.end" },
		]);
	});

	it("reports malformed labels instead of guessing", () => {
		const { spans, problems } = deriveLabels(
			[
				label(1, "working"),
				label(2, "busy"),
				{
					ts: START + 3000,
					kind: "driver",
					name: "label",
					data: { state: "done" },
				},
			],
			meta,
			5,
		);
		expect(problems).toHaveLength(2);
		expect(spans.at(-1)).toEqual({
			t0: 1,
			t1: 5,
			state: "working",
			basis: "driver.test",
		});
	});

	it("clamps labels to the recording", () => {
		const { spans } = deriveLabels(
			[label(-1, "working"), label(99, "done")],
			meta,
			5,
		);
		expect(spans).toEqual([
			{ t0: 0, t1: 5, state: "working", basis: "driver.test" },
		]);
	});
});
