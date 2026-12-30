import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import type { RecordedSession } from "../../../../scripts/attention-eval/lib/corpus";
import {
	type PredictedEntry,
	replaySession,
} from "../../../../scripts/attention-eval/lib/replay";
import { virtualClock } from "../../../../scripts/attention-eval/lib/virtual-clock";
import { CandidateTracker } from "../../../../services/attention/candidate-tracker";
import {
	frameFromMirror,
	linesOfMirror,
} from "../../../../services/attention/screen/frame";
import { readerFor } from "../../../../services/attention/screen/index";
import { AgentPresence } from "../../../../services/attention/screen/presence";
import type { AttentionVerdict } from "../../../../services/attention/types";
import { PtyMirror } from "../../../../services/pty-inspect/pty-mirror";
import {
	exit,
	paint,
	screen,
	session,
	setTitle,
	STARTED_AT_MS,
} from "./make-session";

const CLAUDE = session({
	id: "claude-1",
	cols: 200,
	rows: 55,
	endMs: 20_000,
	cast: [
		[1, "o", paint(screen("claude", "2-1-352-working-hook-userpromptsubmit"))],
		[
			3,
			"o",
			paint(screen("claude", "2-1-352-waiting-hook-permissionrequest-bash")),
		],
		[6, "i", "1"],
		[7, "o", paint(screen("claude", "2-1-352-done-hook-stop"))],
		[8, "r", "180x50"],
		[9, "o", paint(screen("claude", "2-1-352-done-hook-stop"))],
	],
	events: [exit(12_000, 0)],
});

const streaming = screen("codex", "working-streaming-title-only-0.150.0");

const CODEX = session({
	id: "codex-1",
	provider: "codex",
	cliVersion: "0.150.0",
	cols: 140,
	rows: 45,
	endMs: 20_000,
	cast: [
		[1, "o", paint(streaming)],
		// Only the title changes while the reply streams.
		[1.5, "o", setTitle("⠦ codex-delta-flags")],
		[2, "o", setTitle("⠧ codex-delta-flags")],
		[4, "o", setTitle("codex-delta-flags")],
		[6, "r", "200x60"],
		[6.001, "o", paint(screen("codex", "approval-command-0.150.0"))],
	],
	events: [exit(12_000, 0)],
});

/** The same recording fed to a tracker the way the app feeds it: through the mirror. */
async function driveTrackerByHand(
	s: RecordedSession,
): Promise<AttentionVerdict[]> {
	const clock = virtualClock();
	const mirror = new PtyMirror({ cols: s.cols, rows: s.rows });
	const verdicts: AttentionVerdict[] = [];
	const presence = new AgentPresence(linesOfMirror(() => mirror));
	const tracker = new CandidateTracker({
		reader: readerFor(s.provider),
		readFrame: () => {
			const frame = frameFromMirror(mirror);
			presence.see(frame);
			return frame;
		},
		departures: presence.departuresOf(s.provider),
		clock,
		startedAt: 0,
		// A read that never answers leaves only what the screen said, and its
		// time limit running out.
		readReply: () => new Promise(() => {}),
		onVerdict: (v) => {
			if (v.rule !== "reply.read-timeout") verdicts.push(v);
		},
	});
	const exitAt = s.events[0].ts - s.startedAtMs;
	for (const [t, kind, data] of s.cast) {
		if (kind === "i") continue;
		clock.advanceTo(t * 1_000);
		if (kind === "o") {
			mirror.write(data);
			await mirror.drained();
			tracker.noteOutput();
		} else {
			const [cols, rows] = data.split("x").map(Number);
			mirror.resize(cols, rows);
			tracker.noteResize();
		}
	}
	clock.advanceTo(exitAt);
	tracker.noteExit();
	clock.advanceTo(s.endMs);
	tracker.dispose();
	mirror.dispose();
	return verdicts;
}

const entry = (
	sessionId: string,
	turn: number,
	capability: PredictedEntry["capability"],
	atMs: number,
	rule: string,
): PredictedEntry => ({ sessionId, turn, capability, atMs, rule });

/**
 * What each rule of the two recordings claims, written out: read from the
 * verdict, a reader that names the wrong state would agree with itself.
 */
const CLAIMS: Record<string, PredictedEntry["capability"]> = {
	"claude.spinner": "working",
	"claude.dialog": "explicit-waiting",
	"codex.title-spinner": "working",
	"codex.approval": "explicit-waiting",
	"turn-end.unverified": "turn-end",
	"terminal.exit": "unknown",
};

describe("replaySession", () => {
	it("emittedAt includes sampling and settling", async () => {
		expect(await replaySession(CLAUDE)).toEqual([
			entry("claude-1", 1, "working", 1_100, "claude.spinner"),
			entry("claude-1", 1, "explicit-waiting", 3_350, "claude.dialog"),
			// Idle after work is a possible turn end, not a capability.
			entry("claude-1", 1, "turn-end", 7_500, "turn-end.unverified"),
			entry("claude-1", 0, "unknown", 12_000, "terminal.exit"),
		]);
	});

	it.each([CLAUDE, CODEX])(
		"replay and a live tracker emit identical verdicts: $provider",
		async (s) => {
			const verdicts = await driveTrackerByHand(s);
			const entries = await replaySession(s);
			expect(entries).toEqual(
				verdicts.map((v) =>
					entry(s.id, v.turn, CLAIMS[v.rule], v.emittedAt, v.rule),
				),
			);
			expect(entries.length).toBeGreaterThan(2);
		},
	);

	it("follows a turn that streams with only its title moving", async () => {
		expect(await replaySession(CODEX)).toEqual([
			entry("codex-1", 1, "working", 1_150, "codex.title-spinner"),
			entry("codex-1", 1, "turn-end", 4_350, "turn-end.unverified"),
			entry("codex-1", 2, "explicit-waiting", 6_350, "codex.approval"),
			entry("codex-1", 0, "unknown", 12_000, "terminal.exit"),
		]);
	});

	it("a dialog drawn after a turn end is timed like any other output", async () => {
		const s = session({
			cols: 200,
			rows: 55,
			endMs: 20_000,
			cast: [
				[
					1,
					"o",
					paint(screen("claude", "2-1-352-working-hook-userpromptsubmit")),
				],
				[3, "o", paint(screen("claude", "2-1-352-done-hook-stop"))],
				[
					9,
					"o",
					paint(
						screen("claude", "2-1-352-waiting-hook-permissionrequest-bash"),
					),
				],
				// Chunks that change nothing, so the replay goes on yielding.
				...[9.01, 9.02, 9.03, 9.04, 9.05].map((t): [number, "o", string] => [
					t,
					"o",
					"",
				]),
			],
		});
		expect(await replaySession(s)).toContainEqual(
			entry("session-1", 2, "explicit-waiting", 9_350, "claude.dialog"),
		);
	});

	it("a long silence after a turn end adds no reply entry", async () => {
		const s = session({
			cols: 200,
			rows: 55,
			endMs: 20_000,
			cast: [
				[
					1,
					"o",
					paint(screen("claude", "2-1-352-working-hook-userpromptsubmit")),
				],
				[3, "o", paint(screen("claude", "2-1-352-done-hook-stop"))],
			],
		});
		expect((await replaySession(s)).map((e) => e.rule)).toEqual([
			"claude.spinner",
			"turn-end.unverified",
		]);
	});

	it("reports an idle start as nothing scoreable", async () => {
		const idle = session({
			cols: 200,
			rows: 55,
			cast: [[1, "o", paint(screen("claude", "2-1-352-done-hook-stop"))]],
		});
		expect(await replaySession(idle)).toEqual([
			entry("session-1", 0, "unknown", 1_500, "claude.idle-prompt"),
		]);
	});

	it("takes the exit time from the recording's clock", async () => {
		const s = session({ events: [exit(2_500, 1)] });
		expect(s.events[0].ts).toBe(STARTED_AT_MS + 2_500);
		expect(await replaySession(s)).toEqual([
			entry("session-1", 0, "unknown", 2_500, "terminal.exit"),
		]);
	});

	it("replay has no scheduler of its own", () => {
		const src = readFileSync(
			path.resolve(
				__dirname,
				"../../../../scripts/attention-eval/lib/replay.ts",
			),
			"utf8",
		);
		expect(src).toContain("CandidateTracker");
		expect(src).not.toMatch(/ScreenStabilizer|nextDeadline|settle/);
	});
});
