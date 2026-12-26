import { describe, expect, it } from "vitest";
import {
	AttentionNotifier,
	countWaiting,
	decideNotification,
	formatNotification,
	type AttentionNotification,
	type AttentionNotifierInput,
	type AttentionNotifierSettings,
	type AttentionViewContext,
} from "../../../services/attention/attention-notifier";

const SETTINGS: AttentionNotifierSettings = {
	notifications: true,
	sound: true,
	notifyWaiting: true,
	notifyFailed: false,
	notifyDone: false,
};

const AWAY: AttentionViewContext = {
	windowFocused: false,
	visibleTerminalSessionIds: new Set(),
	suppressedWorktreeIds: new Set(),
};

function input(
	over: Partial<AttentionNotifierInput> = {},
): AttentionNotifierInput {
	return {
		key: "t1",
		terminalSessionId: "t1",
		worktreeId: "wt1",
		state: "waiting",
		detail: "Do you want to proceed?",
		hadTurn: true,
		agentLabel: "Claude Code",
		worktreeLabel: "feature/login",
		...over,
	};
}

describe("decideNotification", () => {
	it("notifies on entering waiting, titled with agent + branch and the question", () => {
		const d = decideNotification("working", input(), SETTINGS, AWAY);
		expect(d.reason).toBe("shown");
		expect(d.notification).toEqual({
			key: "t1",
			terminalSessionId: "t1",
			state: "waiting",
			title: "Claude Code needs you — feature/login",
			body: "Do you want to proceed?",
			silent: false,
		});
	});

	it("does not repeat while the state stays waiting", () => {
		const d = decideNotification(
			"waiting",
			input({ detail: "Another question?" }),
			SETTINGS,
			AWAY,
		);
		expect(d).toEqual({ notification: null, reason: "same-state" });
	});

	it("never notifies for working or unknown", () => {
		for (const state of ["working", "unknown"] as const) {
			expect(
				decideNotification("waiting", input({ state }), SETTINGS, AWAY).reason,
			).toBe("not-notifiable");
		}
	});

	it("respects the master toggle and the per-state toggles", () => {
		expect(
			decideNotification(
				"working",
				input(),
				{ ...SETTINGS, notifications: false },
				AWAY,
			).reason,
		).toBe("disabled");
		expect(
			decideNotification(
				"working",
				input(),
				{ ...SETTINGS, notifyWaiting: false },
				AWAY,
			).reason,
		).toBe("state-off");
		// Defaults: waiting only.
		expect(
			decideNotification("working", input({ state: "failed" }), SETTINGS, AWAY)
				.reason,
		).toBe("state-off");
		expect(
			decideNotification("working", input({ state: "done" }), SETTINGS, AWAY)
				.reason,
		).toBe("state-off");
		const all = { ...SETTINGS, notifyFailed: true, notifyDone: true };
		expect(
			decideNotification("working", input({ state: "failed" }), all, AWAY)
				.notification?.title,
		).toBe("Claude Code failed — feature/login");
		expect(
			decideNotification("working", input({ state: "done" }), all, AWAY)
				.notification?.title,
		).toBe("Claude Code is done — feature/login");
	});

	it("does not announce 'done' for an agent that never ran a turn", () => {
		const all = { ...SETTINGS, notifyDone: true };
		expect(
			decideNotification(
				undefined,
				input({ state: "done", hadTurn: false }),
				all,
				AWAY,
			).reason,
		).toBe("no-turn");
	});

	it("stays quiet when the window is focused AND that session is on screen", () => {
		const view = (
			focused: boolean,
			visible: string[],
		): AttentionViewContext => ({
			windowFocused: focused,
			visibleTerminalSessionIds: new Set(visible),
			suppressedWorktreeIds: new Set(),
		});
		expect(
			decideNotification("working", input(), SETTINGS, view(true, ["t1"]))
				.reason,
		).toBe("in-view");
		// Focused, but looking at another session.
		expect(
			decideNotification("working", input(), SETTINGS, view(true, ["t2"]))
				.reason,
		).toBe("shown");
		// On screen, but the app is in the background.
		expect(
			decideNotification("working", input(), SETTINGS, view(false, ["t1"]))
				.reason,
		).toBe("shown");
	});

	it("lets only the workflow speak while a workflow runs in that worktree", () => {
		const view: AttentionViewContext = {
			...AWAY,
			suppressedWorktreeIds: new Set(["wt1"]),
		};
		expect(decideNotification("working", input(), SETTINGS, view).reason).toBe(
			"workflow-suppressed",
		);
		expect(
			decideNotification(
				"working",
				input({ worktreeId: "wt2" }),
				SETTINGS,
				view,
			).reason,
		).toBe("shown");
	});

	it("mutes the sound when the sound setting is off", () => {
		const d = decideNotification(
			"working",
			input(),
			{ ...SETTINGS, sound: false },
			AWAY,
		);
		expect(d.notification?.silent).toBe(true);
	});
});

describe("formatNotification", () => {
	it("falls back to a default body and omits a missing worktree", () => {
		const n = formatNotification(
			input({ detail: null, worktreeLabel: null }),
			"waiting",
			false,
		);
		expect(n.title).toBe("Claude Code needs you");
		expect(n.body).toBe("Waiting for your answer.");
	});

	it("collapses whitespace and truncates long question text", () => {
		const n = formatNotification(
			input({ detail: `Allow\n   this?  ${"x".repeat(400)}` }),
			"waiting",
			false,
		);
		expect(n.body.startsWith("Allow this? xxx")).toBe(true);
		expect(n.body.length).toBe(240);
		expect(n.body.endsWith("…")).toBe(true);
	});
});

describe("countWaiting", () => {
	it("counts waiting sessions, minus those a workflow speaks for", () => {
		const sessions = [
			{ state: "waiting", worktreeId: "a" },
			{ state: "waiting", worktreeId: "b" },
			{ state: "working", worktreeId: "c" },
			{ state: "waiting", worktreeId: null },
		] as const;
		expect(countWaiting(sessions, new Set())).toBe(3);
		expect(countWaiting(sessions, new Set(["b"]))).toBe(2);
	});
});

describe("AttentionNotifier", () => {
	function setup(settings: AttentionNotifierSettings = SETTINGS) {
		const shown: AttentionNotification[] = [];
		const badges: number[] = [];
		let focused = false;
		const notifier = new AttentionNotifier({
			getSettings: () => settings,
			isWindowFocused: () => focused,
			show: (n) => shown.push(n),
			setBadgeCount: (n) => badges.push(n),
		});
		return {
			notifier,
			shown,
			badges,
			setFocused: (v: boolean) => {
				focused = v;
			},
		};
	}

	it("notifies once per entry into waiting and re-arms only after leaving it", () => {
		const { notifier, shown } = setup();
		notifier.handleVerdict(input({ state: "working", detail: null }));
		notifier.handleVerdict(input());
		notifier.handleVerdict(
			input({ detail: "Do you want to proceed? (edited)" }),
		);
		notifier.handleVerdict(input());
		expect(shown).toHaveLength(1);
		notifier.handleVerdict(input({ state: "working", detail: null }));
		notifier.handleVerdict(input({ detail: "Allow Edit(src/a.ts)?" }));
		expect(shown).toHaveLength(2);
		expect(shown[1].body).toBe("Allow Edit(src/a.ts)?");
	});

	it("does not announce later an entry the user was looking at", () => {
		const { notifier, shown, setFocused } = setup();
		notifier.setViewContext({
			visibleTerminalSessionIds: ["t1"],
			suppressedWorktreeIds: [],
		});
		setFocused(true);
		notifier.handleVerdict(input());
		setFocused(false);
		notifier.handleVerdict(input({ detail: "still waiting?" }));
		expect(shown).toHaveLength(0);
	});

	it("keeps the badge equal to the number of waiting sessions", () => {
		const { notifier, badges } = setup();
		notifier.handleVerdict(input({ key: "a", terminalSessionId: "a" }));
		notifier.handleVerdict(
			input({ key: "b", terminalSessionId: "b", worktreeId: "wt2" }),
		);
		expect(badges).toEqual([1, 2]);
		notifier.handleVerdict(
			input({ key: "a", terminalSessionId: "a", state: "working" }),
		);
		expect(badges).toEqual([1, 2, 1]);
		// A workflow starts in wt2: its waiting no longer counts.
		notifier.setViewContext({
			visibleTerminalSessionIds: [],
			suppressedWorktreeIds: ["wt2"],
		});
		expect(badges).toEqual([1, 2, 1, 0]);
		expect(notifier.waitingCount()).toBe(0);
	});

	it("counts a waiting session even when notifications are off", () => {
		const { notifier, shown, badges } = setup({
			...SETTINGS,
			notifications: false,
		});
		notifier.handleVerdict(input());
		expect(shown).toHaveLength(0);
		expect(badges).toEqual([1]);
	});

	it("forgets a session on an unknown verdict or forget()", () => {
		const { notifier, badges, shown } = setup();
		notifier.handleVerdict(input());
		notifier.handleVerdict(input({ state: "unknown", detail: null }));
		expect(badges).toEqual([1, 0]);
		// Forgotten, so the next waiting is a fresh entry.
		notifier.handleVerdict(input());
		expect(shown).toHaveLength(2);
		notifier.forget("t1");
		expect(badges).toEqual([1, 0, 1, 0]);
	});

	it("handles external sessions (no terminal session id)", () => {
		const { notifier, shown, setFocused } = setup();
		setFocused(true);
		notifier.handleVerdict(
			input({
				key: "cwd:/elsewhere",
				terminalSessionId: null,
				worktreeId: null,
				worktreeLabel: "elsewhere",
			}),
		);
		expect(shown).toHaveLength(1);
		expect(shown[0].title).toBe("Claude Code needs you — elsewhere");
	});
});
