// @vitest-environment node
import { describe, expect, it } from "vitest";
import type {
	CastEvent,
	SessionEvent,
	SessionMeta,
} from "../../../../scripts/attention-bench/lib/format";
import {
	replaySession,
	type LoadedSession,
} from "../../../../scripts/attention-bench/lib/replay";
import type { AgentSignal } from "../../../../services/attention/detector/types";
import { fakeAdapter } from "../helpers/fakes";

const CLEAR = "\x1b[2J\x1b[H";
const screen = (text: string) => CLEAR + text.replace(/\n/g, "\r\n");
// The replay mechanics under test (virtual clock, frame coalescing, fusion)
// must not depend on any one CLI's screen rules: a stand-in adapter reads
// the first word of the screen (see helpers/fakes.ts).
const adapter = fakeAdapter("claude");
const SPINNER = screen("SPIN 12s");
const IDLE = screen("IDLE");
const START = 5_000_000;

function session(
	cast: CastEvent[],
	events: SessionEvent[] = [],
	over: Partial<SessionMeta> = {},
	endSec = 10,
): LoadedSession {
	return {
		dir: "/nowhere",
		meta: {
			id: "t1",
			cli: "claude",
			cliVersion: "0.0.0",
			tier: "scripted-model",
			repo: "r",
			scenario: "s",
			command: "claude",
			cols: 80,
			rows: 24,
			startedAtMs: START,
			durationSec: endSec,
			exitCode: null,
			origin: "phingoo",
			...over,
		},
		cast,
		events,
		endSec,
	};
}
const states = (t: { t0: number; t1: number; state: string }[]) =>
	t.map((s) => [s.t0, s.t1, s.state]);

describe("replaySession", () => {
	it("reads coalesced frames every 50 ms and fires settle timers on the virtual clock", async () => {
		const { timeline, framesFed, adapterId } = await replaySession(
			session([
				[1.0, "o", SPINNER],
				[3.01, "o", IDLE],
			]),
			{ mode: "screen", adapter },
		);
		expect(adapterId).toBe("claude");
		expect(framesFed).toBe(2);
		// Spinner written at 1.00 is read at the 1.05 frame; idle written at
		// 3.01 is read at 3.05 and believed once it has held for settle.done.
		expect(states(timeline)).toEqual([
			[0, 1.05, "unknown"],
			[1.05, (3050 + adapter.settle.done) / 1000, "working"],
			[(3050 + adapter.settle.done) / 1000, 10, "done"],
		]);
		expect(timeline[1].rule).toBe("fake.spin");
	});

	it("coalesces chunks that land in the same 50 ms window into one frame", async () => {
		const { framesFed, timeline } = await replaySession(
			session([
				[1.0, "o", IDLE],
				[1.01, "o", SPINNER],
				[1.04, "o", IDLE],
				[1.06, "o", SPINNER],
			]),
			{ mode: "screen", adapter },
		);
		expect(framesFed).toBe(2);
		// The idle screen at the 1.05 read never settles: the spinner is back at 1.10.
		expect(states(timeline)).toEqual([
			[0, 1.1, "unknown"],
			[1.1, 10, "working"],
		]);
	});

	it("does not flip to done in a gap shorter than the settle time", async () => {
		const { timeline } = await replaySession(
			session([
				[1.0, "o", SPINNER],
				[2.0, "o", IDLE],
				[2.5, "o", SPINNER],
			]),
			{ mode: "screen", adapter },
		);
		expect(states(timeline)).toEqual([
			[0, 1.05, "unknown"],
			[1.05, 10, "working"],
		]);
	});

	it("applies resize events and falls back to the generic adapter", async () => {
		const { adapterId, snapshots } = await replaySession(
			session(
				[
					[0.5, "r", "20x5"],
					[1.0, "o", "0123456789012345678901234"],
				],
				[],
				{ cli: "some-unknown-cli" },
			),
			{ mode: "screen", snapshotsAt: [2] },
		);
		expect(adapterId).toBe("generic");
		const lines = snapshots.get(2) ?? [];
		expect(lines).toHaveLength(5);
		expect(lines[0]).toBe("01234567890123456789");
		expect(lines[1]).toBe("01234");
	});

	it("reports the process exit after the last output", async () => {
		const { timeline } = await replaySession(
			session(
				[[1.0, "o", SPINNER]],
				[
					{
						ts: START + 4000,
						kind: "exit",
						name: "exit",
						data: { exitCode: 3 },
					},
				],
			),
			{ mode: "screen", adapter },
		);
		expect(states(timeline)).toEqual([
			[0, 1.05, "unknown"],
			[1.05, 4, "working"],
			[4, 10, "failed"],
		]);
		expect(timeline[2].rule).toBe("lifecycle.exit-nonzero");
	});

	const normalizers = {
		hook: (payload: unknown, at: number): AgentSignal | null => {
			const name = (payload as { hook_event_name?: string }).hook_event_name;
			const kind =
				name === "Notification"
					? "needs-input"
					: name === "Stop"
						? "turn-end"
						: name === "UserPromptSubmit"
							? "turn-start"
							: null;
			return kind ? { source: "hook", kind, at, detail: null } : null;
		},
		transcript: null,
	};
	const hook = (sec: number, name: string): SessionEvent => ({
		ts: START + sec * 1000,
		kind: "hook",
		name,
		data: { hook_event_name: name },
	});

	it("hooks mode ignores the screen and the exit, and follows hook signals", async () => {
		const { timeline, framesFed, signalsFed, hookNormalizer } =
			await replaySession(
				session(
					[[1.0, "o", SPINNER]],
					[
						hook(2, "UserPromptSubmit"),
						hook(4, "Notification"),
						hook(4.5, "PostToolUse"),
						hook(6, "Stop"),
						{
							ts: START + 8000,
							kind: "exit",
							name: "exit",
							data: { exitCode: 1 },
						},
					],
				),
				{ mode: "hooks", normalizers },
			);
		expect(framesFed).toBe(0);
		expect(signalsFed).toBe(3);
		expect(hookNormalizer).toBe(true);
		expect(states(timeline)).toEqual([
			[0, 2, "unknown"],
			[2, 4, "working"],
			[4, 6, "waiting"],
			[6, 10, "done"],
		]);
	});

	it("screen+hooks mode fuses both, the newest change winning", async () => {
		const { timeline } = await replaySession(
			session(
				[
					[1.0, "o", SPINNER],
					[5.0, "o", SPINNER.replace("12s", "16s")],
				],
				[hook(3, "Notification")],
			),
			{ mode: "screen+hooks", normalizers, adapter },
		);
		// The screen never changes state after the hook, so the hook holds.
		expect(states(timeline)).toEqual([
			[0, 1.05, "unknown"],
			[1.05, 3, "working"],
			[3, 10, "waiting"],
		]);
	});

	it("never feeds a ground-truth label line to the detector, and tolerates a missing normalizer", async () => {
		const { timeline, signalsFed, hookNormalizer } = await replaySession(
			session(
				[],
				[
					{
						ts: START + 1000,
						kind: "hook",
						name: "label",
						data: {
							state: "waiting",
							basis: "hook.x",
							hook_event_name: "Notification",
						},
					},
				],
				{ cli: "cli-without-hooks-file" },
			),
			{ mode: "hooks" },
		);
		expect(hookNormalizer).toBe(false);
		expect(signalsFed).toBe(0);
		expect(states(timeline)).toEqual([[0, 10, "unknown"]]);
	});
	describe("terminal state reports (OSC 7501) in the pty stream", () => {
		const osc = (body: string) => `\x1b]7501;${body}\x1b\\`;
		const cast: CastEvent[] = [
			[1.0, "o", `starting${osc("state=working:app=codex")}`],
			// A `done` for 200 ms before a tool call: never reported.
			[3.0, "o", osc("state=done:app=codex")],
			[3.2, "o", osc("state=working:app=codex")],
			[5.0, "o", osc("state=blocked:app=codex:kind=permission")],
			[6.0, "o", osc("state=working:app=codex")],
			[8.0, "o", osc("state=done:app=codex")],
		];

		it("screen mode feeds them at the time of their chunk, held by the core", async () => {
			const { timeline, terminalStatesFed, signalsFed } = await replaySession(
				session(cast),
				{ mode: "screen", adapter },
			);
			expect(terminalStatesFed).toBe(6);
			expect(signalsFed).toBe(0);
			expect(states(timeline)).toEqual([
				[0, 1.15, "unknown"],
				[1.15, 5, "working"],
				[5, 6.15, "waiting"],
				[6.15, 8.4, "working"],
				[8.4, 10, "done"],
			]);
			expect(timeline[2].rule).toBe("terminal.needs-input");
		});

		it("terminalState: false replays the rendered screen alone", async () => {
			const { timeline, terminalStatesFed } = await replaySession(
				session(cast),
				{ mode: "screen", adapter, terminalState: false },
			);
			expect(terminalStatesFed).toBe(0);
			expect(states(timeline)).toEqual([[0, 10, "unknown"]]);
		});

		it("hooks mode has no pty and never sees them", async () => {
			const { timeline, terminalStatesFed } = await replaySession(
				session(cast),
				{ mode: "hooks", normalizers },
			);
			expect(terminalStatesFed).toBe(0);
			expect(states(timeline)).toEqual([[0, 10, "unknown"]]);
		});
	});
});
