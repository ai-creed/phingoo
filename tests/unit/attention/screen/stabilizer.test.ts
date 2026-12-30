import { describe, expect, it } from "vitest";
import { claudeReader } from "../../../../services/attention/screen/claude.js";
import type { Departures } from "../../../../services/attention/screen/presence.js";
import {
	ScreenStabilizer,
	UNRECOGNIZED_WITHDRAW_MS,
} from "../../../../services/attention/screen/stabilizer.js";
import type {
	ScreenReading,
	ScreenState,
	SettleTimes,
} from "../../../../services/attention/types.js";

const SETTLE: SettleTimes = {
	working: 150,
	waiting: 250,
	idle: 400,
	failed: 500,
};

function r(state: ScreenState, rule: string = state): ScreenReading {
	return { state, rule };
}

const W = r("working");
const A = r("waiting");
const M = r("menu");
const I = r("idle");
const F = r("failed");
const U = r("unknown");
const EXITED = r("exited");

/** No reading here has an exit line. One that says "exited" is always new. */
const NO_LINES: Departures = {
	rule: "claude.exited",
	count: () => 0,
	isLast: () => true,
	isDoubtful: () => false,
};

function stabilizer(): ScreenStabilizer {
	return new ScreenStabilizer(SETTLE, NO_LINES);
}

/** Holds `reading` from `at` for its settle time and returns the change. */
function settle(
	s: ScreenStabilizer,
	reading: ScreenReading,
	at: number,
	forMs: number,
) {
	s.observe(reading, at);
	return s.observe(reading, at + forMs);
}

function settleWorking(s: ScreenStabilizer, at: number): void {
	expect(settle(s, W, at, SETTLE.working)).toMatchObject({ state: "working" });
}

function settleWaiting(s: ScreenStabilizer, at: number): void {
	expect(settle(s, A, at, SETTLE.waiting)).toMatchObject({ state: "waiting" });
}

function settleIdle(s: ScreenStabilizer, at: number): void {
	expect(settle(s, I, at, SETTLE.idle)).toMatchObject({ state: "idle" });
}

describe("ScreenStabilizer settling", () => {
	it("working at 0, approval at 50, stale deadline at 150", () => {
		const s = stabilizer();
		expect(s.observe(W, 0)).toBeNull();
		expect(s.nextDeadline()).toBe(150);
		expect(s.observe(A, 50)).toBeNull();
		expect(s.nextDeadline()).toBe(300);
		expect(s.observe(A, 150)).toBeNull();
		expect(s.observe(A, 300)).toMatchObject({
			state: "waiting",
			since: 50,
			at: 300,
		});
		expect(s.nextDeadline()).toBeNull();
	});

	it("settles at the deadline exactly and not 1 ms before", () => {
		const s = stabilizer();
		s.observe(F, 0);
		expect(s.observe(F, 499)).toBeNull();
		expect(s.observe(F, 500)).toEqual({
			state: "failed",
			rule: "failed",
			since: 0,
			at: 500,
		});
	});

	it("settles at once when the settle time is 0", () => {
		const s = new ScreenStabilizer(claudeReader.settle, NO_LINES);
		expect(s.observe(W, 7)).toEqual({
			state: "working",
			rule: "working",
			since: 7,
			at: 7,
		});
		expect(s.nextDeadline()).toBeNull();
		expect(s.observe(W, 107)).toBeNull();
	});

	it("an incompatible reading cancels the pending one", () => {
		const s = stabilizer();
		s.observe(I, 0);
		s.observe(W, 390);
		expect(s.observe(I, 395)).toBeNull();
		expect(s.observe(I, 400)).toBeNull();
		expect(s.observe(I, 794)).toBeNull();
		expect(s.observe(I, 795)).toMatchObject({
			state: "idle",
			since: 395,
			at: 795,
		});
	});

	it("redraws keep the first start time", () => {
		const s = stabilizer();
		s.observe(r("waiting", "a"), 0);
		s.observe(r("waiting", "b"), 200);
		expect(s.observe(r("waiting", "c"), 250)).toEqual({
			state: "waiting",
			rule: "c",
			since: 0,
			at: 250,
		});
	});

	it("reports a settled state once, even when the rule changes", () => {
		const s = stabilizer();
		settleWaiting(s, 0);
		expect(s.observe(A, 300)).toBeNull();
		expect(s.observe(r("waiting", "other"), 1_000)).toBeNull();
		expect(s.nextDeadline()).toBeNull();
	});

	it("a blip that never settles does not repeat the settled state", () => {
		const s = stabilizer();
		settleWaiting(s, 0);
		s.observe(W, 1_000);
		expect(s.observe(A, 1_100)).toBeNull();
		expect(s.nextDeadline()).toBeNull();
		expect(s.observe(A, 5_000)).toBeNull();
	});

	it("an unknown frame cancels a pending change", () => {
		const s = stabilizer();
		s.observe(A, 0);
		s.observe(U, 100);
		expect(s.nextDeadline()).toBeNull();
		expect(s.observe(A, 260)).toBeNull();
		expect(s.observe(A, 510)).toMatchObject({
			state: "waiting",
			since: 260,
			at: 510,
		});
	});
});

describe("ScreenStabilizer unrecognized screens", () => {
	it("an overlay over a settled wait keeps the wait, then withdraws it", () => {
		const s = stabilizer();
		settleWaiting(s, 0);
		expect(s.observe(U, 1_000)).toBeNull();
		expect(s.nextDeadline()).toBe(1_000 + UNRECOGNIZED_WITHDRAW_MS);
		expect(s.observe(U, 10_999)).toBeNull();
		expect(s.observe(U, 11_000)).toEqual({
			state: "withdrawn",
			rule: "unknown",
			since: 1_000,
			at: 11_000,
		});
		expect(s.nextDeadline()).toBeNull();
		expect(s.observe(U, 30_000)).toBeNull();
	});

	it("a recognized frame restarts the unrecognized clock", () => {
		const s = stabilizer();
		settleWaiting(s, 0);
		s.observe(U, 1_000);
		s.observe(A, 5_000);
		expect(s.nextDeadline()).toBeNull();
		s.observe(U, 6_000);
		expect(s.nextDeadline()).toBe(16_000);
		expect(s.observe(U, 11_000)).toBeNull();
		expect(s.observe(U, 16_000)).toMatchObject({ state: "withdrawn" });
	});

	it("has nothing to withdraw before anything settled", () => {
		const s = stabilizer();
		s.observe(U, 0);
		expect(s.nextDeadline()).toBeNull();
		expect(s.observe(U, 20_000)).toBeNull();
	});

	it("reports the same state again after a withdrawal", () => {
		const s = stabilizer();
		settleWaiting(s, 0);
		s.observe(U, 1_000);
		expect(s.observe(U, 11_000)).toMatchObject({ state: "withdrawn" });
		expect(s.observe(A, 12_000)).toBeNull();
		expect(s.observe(A, 12_250)).toEqual({
			state: "waiting",
			rule: "waiting",
			since: 12_000,
			at: 12_250,
		});
	});
});

describe("ScreenStabilizer missing samples", () => {
	it("a missing sample never withdraws or settles", () => {
		const s = stabilizer();
		settleWaiting(s, 0);
		s.observe(U, 1_000);
		expect(s.observe(null, 11_000)).toBeNull();
		expect(s.nextDeadline()).toBeNull();
		s.observe(W, 12_000);
		expect(s.observe(null, 12_150)).toBeNull();
		expect(s.nextDeadline()).toBeNull();
	});

	it("a pending change starts over after a gap", () => {
		const s = stabilizer();
		s.observe(A, 0);
		s.observe(null, 100);
		expect(s.observe(A, 5_000)).toBeNull();
		expect(s.nextDeadline()).toBe(5_250);
		expect(s.observe(A, 5_250)).toMatchObject({
			state: "waiting",
			since: 5_000,
		});
	});

	it("the unrecognized clock starts over after a gap", () => {
		const s = stabilizer();
		settleWaiting(s, 0);
		s.observe(U, 1_000);
		s.observe(null, 2_000);
		expect(s.observe(U, 11_000)).toBeNull();
		expect(s.nextDeadline()).toBe(21_000);
		expect(s.observe(U, 21_000)).toMatchObject({
			state: "withdrawn",
			since: 11_000,
		});
	});

	it("a gap does not repeat the settled state", () => {
		const s = stabilizer();
		settleWaiting(s, 0);
		s.observe(null, 1_000);
		expect(s.observe(A, 2_000)).toBeNull();
		expect(s.observe(A, 2_250)).toBeNull();
	});
});

describe("ScreenStabilizer exit", () => {
	it("exit is immediate and reported once", () => {
		const s = stabilizer();
		settleWorking(s, 0);
		expect(s.observe(EXITED, 500)).toEqual({
			state: "exited",
			rule: "exited",
			since: 500,
			at: 500,
		});
		expect(s.observe(EXITED, 600)).toBeNull();
		expect(s.observe(U, 700)).toBeNull();
		expect(s.nextDeadline()).toBeNull();
		expect(s.observe(U, 20_000)).toBeNull();
	});

	it("exit cancels a pending change", () => {
		const s = stabilizer();
		s.observe(A, 0);
		expect(s.observe(EXITED, 100)).toMatchObject({ state: "exited" });
		expect(s.nextDeadline()).toBeNull();
	});

	it("settles a new agent's first frame as usual", () => {
		const s = stabilizer();
		settleIdle(s, 0);
		s.observe(EXITED, 1_000);
		expect(s.observe(I, 2_000)).toBeNull();
		expect(s.observe(I, 2_400)).toMatchObject({ state: "idle", since: 2_000 });
	});
});

describe("ScreenStabilizer dialogs and failures after an exit", () => {
	/** An agent that worked and left at 1,000. */
	function exited(): ScreenStabilizer {
		const s = stabilizer();
		settleWorking(s, 0);
		expect(s.observe(EXITED, 1_000)).toMatchObject({ state: "exited" });
		return s;
	}

	it.each([
		["request", A],
		["menu", M],
		["failure", F],
	])("a %s is not believed, however long it stays", (_, printed) => {
		const s = exited();
		s.observe(U, 1_500);
		for (const at of [2_000, 2_250, 2_500, 12_000, 60_000]) {
			expect(s.observe(printed, at)).toBeNull();
			expect(s.nextDeadline()).toBeNull();
		}
	});

	it.each([
		["idle", "request", I, A, "waiting"],
		["idle", "failure", I, F, "failed"],
		["working", "request", W, A, "waiting"],
		["working", "menu", W, M, "waiting"],
		["working", "failure", W, F, "failed"],
	])(
		"after a settled %s screen a %s is believed again",
		(_, __, live, screen, state) => {
			const s = exited();
			expect(settle(s, live, 2_000, 400)).toMatchObject({ state: live.state });
			expect(settle(s, screen, 3_000, 500)).toMatchObject({
				state,
				since: 3_000,
			});
		},
	);

	it("a live screen that never settles shows no agent", () => {
		const s = exited();
		s.observe(I, 2_000);
		s.observe(A, 2_100);
		s.observe(W, 2_200);
		expect(settle(s, A, 2_300, 1_000)).toBeNull();
	});

	it("an unreadable screen shows no agent", () => {
		const s = exited();
		s.observe(null, 2_000);
		expect(settle(s, A, 3_000, SETTLE.waiting)).toBeNull();
	});

	it.each([
		["request", A, "waiting"],
		["menu", M, "waiting"],
		["failure", F, "failed"],
	])("a %s after a launch is believed", (_, screen, state) => {
		const s = exited();
		s.noteLaunch();
		// The old exit stays on the screen until the new agent draws.
		expect(s.observe(EXITED, 2_000)).toBeNull();
		expect(settle(s, screen, 3_000, 500)).toMatchObject({ state });
	});

	it("each exit starts it again", () => {
		const s = exited();
		s.noteLaunch();
		settleIdle(s, 2_000);
		expect(s.observe(EXITED, 4_000)).toMatchObject({ state: "exited" });
		expect(settle(s, A, 5_000, SETTLE.waiting)).toBeNull();
	});

	it("a launch in a terminal without an exit changes nothing", () => {
		const s = stabilizer();
		settleIdle(s, 0);
		s.noteLaunch();
		expect(settle(s, M, 1_000, SETTLE.waiting)).toBeNull();
	});
});

describe("ScreenStabilizer rebinding", () => {
	it("starts every clock and count again", () => {
		const s = stabilizer();
		settleIdle(s, 0);
		s.observe(W, 1_000);
		s.noteRebound();
		expect(s.nextDeadline()).toBeNull();
		expect(s.observe(W, 1_100)).toBeNull();
		s.observe(U, 1_200);
		s.noteRebound();
		// A menu after idle would be the user's own.
		expect(settle(s, M, 12_000, SETTLE.waiting)).toMatchObject({
			state: "waiting",
			since: 12_000,
		});
		s.observe(U, 13_000);
		s.noteRebound();
		expect(settle(s, I, 14_000, SETTLE.idle)).toMatchObject({ state: "idle" });
		expect(s.observe(U, 24_000)).toBeNull();
	});
});

describe("ScreenStabilizer screens a shell could have drawn", () => {
	const shellLike = (reading: ScreenReading): ScreenReading => ({
		...reading,
		shellLike: true,
	});

	it.each([
		["idle", I],
		["working", W],
		["failed", F],
	])("one that reads as %s shows no agent by itself", (_, screen) => {
		const s = stabilizer();
		const never = (at: number) => {
			expect(settle(s, shellLike(screen), at, 1_000)).toBeNull();
			expect(s.nextDeadline()).toBeNull();
		};
		never(0);
		s.noteLaunch();
		never(2_000);
		settleIdle(s, 4_000);
		expect(s.observe(EXITED, 5_000)).toMatchObject({ state: "exited" });
		never(6_000);
		s.noteRebound();
		never(8_000);
	});

	it("one counts while an agent is known to be there", () => {
		const s = stabilizer();
		settleWorking(s, 0);
		expect(settle(s, shellLike(I), 1_000, SETTLE.idle)).toEqual({
			state: "idle",
			rule: "idle",
			since: 1_000,
			at: 1_400,
		});
		s.noteRebound();
		expect(settle(s, shellLike(I), 2_000, SETTLE.idle)).toMatchObject({
			state: "idle",
			since: 2_000,
		});
	});

	it("one goes on with what a certain screen began, but not with another state", () => {
		const s = stabilizer();
		s.observe(I, 0);
		expect(s.observe(shellLike(I), SETTLE.idle)).toMatchObject({
			state: "idle",
			since: 0,
		});
		const other = stabilizer();
		other.observe(I, 0);
		expect(settle(other, shellLike(W), 100, 1_000)).toBeNull();
		expect(settle(other, shellLike(I), 2_000, 1_000)).toBeNull();
	});

	it("a dialog alone does not make one count", () => {
		const s = stabilizer();
		settleWaiting(s, 0);
		expect(settle(s, shellLike(I), 1_000, 1_000)).toBeNull();
	});
});

describe("ScreenStabilizer dialogs after idle", () => {
	it("an approval after a settled idle is a wait", () => {
		const s = stabilizer();
		settleIdle(s, 0);
		expect(s.observe(A, 1_000)).toBeNull();
		expect(s.observe(A, 1_250)).toMatchObject({
			state: "waiting",
			since: 1_000,
		});
	});

	it("an unidentified menu after a settled idle is not a wait", () => {
		const s = stabilizer();
		settleIdle(s, 0);
		s.observe(M, 1_000);
		expect(s.observe(M, 1_250)).toBeNull();
		expect(s.observe(M, 11_000)).toMatchObject({ state: "withdrawn" });
		expect(s.observe(M, 11_100)).toBeNull();
		expect(s.observe(M, 20_000)).toBeNull();
		expect(s.nextDeadline()).toBeNull();
	});

	it("an unidentified menu at start-up is a wait", () => {
		const s = stabilizer();
		s.observe(M, 0);
		expect(s.observe(M, 250)).toEqual({
			state: "waiting",
			rule: "menu",
			since: 0,
			at: 250,
		});
	});

	it("an unidentified menu during work is a wait", () => {
		const s = stabilizer();
		settleIdle(s, 0);
		settleWorking(s, 1_000);
		expect(settle(s, M, 2_000, SETTLE.waiting)).toMatchObject({
			state: "waiting",
			since: 2_000,
		});
	});

	it("an unidentified menu after a settled failure is not a wait", () => {
		const s = stabilizer();
		settleWorking(s, 0);
		expect(settle(s, F, 1_000, SETTLE.failed)).toMatchObject({
			state: "failed",
		});
		s.observe(M, 5_000);
		expect(s.observe(M, 5_250)).toBeNull();
		expect(s.observe(M, 15_000)).toMatchObject({ state: "withdrawn" });
	});

	it("an unidentified menu after a failure at start-up is not a wait", () => {
		const s = stabilizer();
		settle(s, F, 0, SETTLE.failed);
		s.observe(M, 5_000);
		expect(s.observe(M, 5_250)).toBeNull();
		expect(s.observe(M, 15_000)).toMatchObject({ state: "withdrawn" });
	});

	it("work that never settles leaves a menu unrecognized", () => {
		const s = stabilizer();
		settleIdle(s, 0);
		s.observe(W, 1_000);
		s.observe(M, 1_100);
		expect(s.observe(M, 1_350)).toBeNull();
	});

	it("a menu and a request are the same run when no idle has settled", () => {
		const s = stabilizer();
		s.observe(M, 0);
		expect(s.observe(A, 250)).toMatchObject({ state: "waiting", since: 0 });
	});

	it("a menu over a request made after idle withdraws it in time", () => {
		const s = stabilizer();
		settleIdle(s, 0);
		settleWaiting(s, 1_000);
		s.observe(M, 2_000);
		expect(s.observe(M, 12_000)).toMatchObject({ state: "withdrawn" });
	});
});
