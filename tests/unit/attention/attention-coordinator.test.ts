import { describe, expect, it } from "vitest";
import type {
	AttentionSyncContext,
	AttentionVerdictEvent,
} from "../../../shared/contracts/events";
import { AttentionCoordinator } from "../../../services/attention/attention-coordinator";
import { AttentionDetectorService } from "../../../services/attention/attention-detector-service";
import {
	AttentionNotifier,
	type AttentionNotification,
} from "../../../services/attention/attention-notifier";
import type { AttentionLogEvent } from "../../../services/diagnostics/agent-attention-logger";
import { AttentionLogEventSchema } from "../../../services/diagnostics/agent-attention-logger";
import {
	FakeClock,
	FakeMirror,
	fakeAdapters,
	IDLE,
	PERMISSION,
	SPINNER,
} from "./helpers/fakes";

function setup() {
	const clock = new FakeClock();
	const mirrors = new Map<string, FakeMirror>();
	const detector = new AttentionDetectorService({
		getMirror: (id) => mirrors.get(id),
		now: clock.now,
		setTimer: clock.setTimer,
		clearTimer: clock.clearTimer,
		adapters: fakeAdapters(),
	});
	const shown: AttentionNotification[] = [];
	const badges: number[] = [];
	const notifier = new AttentionNotifier({
		getSettings: () => ({
			notifications: true,
			sound: true,
			notifyWaiting: true,
			notifyFailed: false,
			notifyDone: false,
		}),
		isWindowFocused: () => false,
		show: (n) => shown.push(n),
		setBadgeCount: (n) => badges.push(n),
	});
	const sent: AttentionVerdictEvent[] = [];
	const logged: AttentionLogEvent[] = [];
	const coordinator = new AttentionCoordinator({
		detector,
		notifier,
		getSessionCwd: (id) => `/repo/${id}`,
		sendVerdict: (e) => sent.push(e),
		log: (e) => logged.push(e),
		now: clock.now,
	});
	const context = (
		over: Partial<AttentionSyncContext> = {},
	): AttentionSyncContext => ({
		workspaceId: "ws1",
		resync: false,
		agents: [
			{
				terminalSessionId: "t1",
				worktreeId: "wt1",
				command: "claude",
				label: "claude",
				provider: "claude",
			},
		],
		visibleTerminalSessionIds: [],
		suppressedWorktreeIds: [],
		worktreeLabels: { wt1: "feature/login" },
		...over,
	});
	return {
		clock,
		mirrors,
		detector,
		coordinator,
		shown,
		badges,
		sent,
		logged,
		context,
	};
}

describe("AttentionCoordinator", () => {
	it("tracks published agents and fans a verdict out to renderer, log and notifier", () => {
		const {
			clock,
			mirrors,
			detector,
			coordinator,
			shown,
			sent,
			logged,
			context,
		} = setup();
		const mirror = new FakeMirror(SPINNER);
		mirrors.set("t1", mirror);
		coordinator.applyContext(context());
		clock.advance(0);
		mirror.setScreen(PERMISSION);
		detector.noteOutput("t1");
		clock.advance(400);

		expect(sent.map((e) => e.verdict.state)).toEqual(["working", "waiting"]);
		expect(sent[1]).toMatchObject({
			terminalSessionId: "t1",
			adapterId: "claude",
			hadTurn: true,
		});
		expect(logged.at(-1)).toMatchObject({
			type: "detector",
			worktreeId: "wt1",
			terminalSessionId: "t1",
			provider: "claude",
			adapter: "claude",
			state: "waiting",
			source: "screen",
			rule: "fake.ask",
			detail: "Do you want to proceed?",
		});
		for (const event of logged) {
			expect(AttentionLogEventSchema.safeParse(event).success).toBe(true);
		}
		expect(shown).toHaveLength(1);
		expect(shown[0].title).toBe("Claude Code needs you — feature/login");
		expect(shown[0].body).toBe("Do you want to proceed?");
	});

	it("untracks agents missing from their own workspace's snapshot only", () => {
		const { mirrors, detector, coordinator, context } = setup();
		mirrors.set("t1", new FakeMirror(SPINNER));
		mirrors.set("t9", new FakeMirror(SPINNER));
		coordinator.applyContext(context());
		coordinator.applyContext(
			context({
				workspaceId: "ws2",
				agents: [
					{
						terminalSessionId: "t9",
						worktreeId: "wt9",
						command: "claude",
						label: "claude",
						provider: "claude",
					},
				],
			}),
		);
		// ws2's snapshot says nothing about ws1's agents.
		expect(detector.trackedSessionIds().sort()).toEqual(["t1", "t9"]);
		coordinator.applyContext(context({ agents: [] }));
		expect(detector.trackedSessionIds()).toEqual(["t9"]);
	});

	it("replays current verdicts to a renderer that just loaded", () => {
		const { clock, mirrors, coordinator, sent, context } = setup();
		mirrors.set("t1", new FakeMirror(SPINNER));
		coordinator.applyContext(context());
		clock.advance(0);
		expect(sent).toHaveLength(1);
		coordinator.applyContext(context());
		expect(sent).toHaveLength(1);
		coordinator.applyContext(context({ resync: true }));
		expect(sent).toHaveLength(2);
		expect(sent[1].verdict.state).toBe("working");
	});

	it("does not notify for a worktree where a workflow runs", () => {
		const { clock, mirrors, coordinator, shown, badges, context } = setup();
		mirrors.set("t1", new FakeMirror(PERMISSION));
		coordinator.applyContext(context({ suppressedWorktreeIds: ["wt1"] }));
		clock.advance(1000);
		expect(shown).toHaveLength(0);
		expect(badges).toEqual([]);
	});

	it("switches the detector with the attention.detector setting", () => {
		const { clock, mirrors, detector, coordinator, sent, context } = setup();
		mirrors.set("t1", new FakeMirror(SPINNER));
		coordinator.applyContext(context());
		clock.advance(0);
		coordinator.applySettings({ detector: "legacy" });
		expect(detector.isEnabled()).toBe(false);
		expect(sent.at(-1)?.verdict.state).toBe("unknown");
		coordinator.applySettings({ detector: "screen" });
		clock.advance(0);
		expect(sent.at(-1)?.verdict.state).toBe("working");
	});

	it("reports the exit and forgets the session", () => {
		const { clock, mirrors, detector, coordinator, sent, badges, context } =
			setup();
		mirrors.set("t1", new FakeMirror(PERMISSION));
		coordinator.applyContext(context());
		clock.advance(1000);
		expect(badges).toEqual([1]);
		coordinator.noteExit("t1", 1);
		expect(sent.at(-1)?.verdict).toMatchObject({
			state: "failed",
			source: "lifecycle",
		});
		expect(badges).toEqual([1, 0]);
		expect(detector.isTracked("t1")).toBe(false);
	});

	it("falls back to the directory name for a worktree it has no label for", () => {
		const { clock, mirrors, coordinator, shown, context } = setup();
		mirrors.set("t1", new FakeMirror(PERMISSION));
		coordinator.applyContext(context({ worktreeLabels: {} }));
		clock.advance(1000);
		expect(shown[0].title).toBe("Claude Code needs you — t1");
	});

	it("keeps idle-at-first-prompt out of the 'done' notifications", () => {
		const { clock, mirrors, coordinator, shown, sent, context } = setup();
		mirrors.set("t1", new FakeMirror(IDLE));
		coordinator.applyContext(context());
		clock.advance(2000);
		expect(sent.at(-1)).toMatchObject({
			verdict: { state: "done" },
			hadTurn: false,
		});
		expect(shown).toHaveLength(0);
	});
});
