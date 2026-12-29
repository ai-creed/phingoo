import { describe, expect, it } from "vitest";
import type { ReplyEvidence } from "../../../services/attention/transcript/select-reply.js";
import type { AttentionProvider } from "../../../services/attention/types.js";
import {
	APPROVAL,
	EXITED,
	FAILED,
	harness,
	IDLE,
	PICKER,
	PROVIDERS,
	type ReplyRead,
	WORKING,
} from "./tracker-harness.js";

type Harness = ReturnType<typeof harness>;

const completed = (text: string): ReplyEvidence => ({
	kind: "completed",
	text,
	startedAt: 0,
	completedAt: 0,
});
const DONE = completed("Tests passed.");
const QUESTION = completed("Which database should the migration target?");
const NOT_YET: ReplyEvidence = { kind: "pending", reason: "no-end" };
/** When the reads are due, in ms after the turn's settled end. */
const DUE = [0, 250, 500, 750, 1_000, 1_250, 1_500, 1_750, 1_900];
/** No read starts later than this. */
const LAST_START = 2_000;
/** How long after that an answer still counts. */
const GRACE = 250;

/** Lets the tracker's promise handlers run. */
const flush = () => new Promise((resolve) => setImmediate(resolve));

/** Time passes in small steps, so an answered read can set its next timer. */
async function advance(h: Harness, ms: number) {
	const end = h.clock.now() + ms;
	while (h.clock.now() < end) {
		h.clock.advanceTo(Math.min(h.clock.now() + 10, end));
		await flush();
	}
}

async function answer(read: ReplyRead, reply: ReplyEvidence) {
	read.resolve(reply);
	await flush();
}

/** Draws the idle composer and stops at the moment it settles. */
function settleIdle(h: Harness, provider: AttentionProvider = "claude") {
	h.show(IDLE[provider]);
	h.tracker.noteOutput();
	const reads = h.reads.length;
	const limit = h.clock.now() + 5_000;
	while (h.reads.length === reads) {
		if (h.clock.now() >= limit) throw new Error("no read started");
		h.clock.advanceTo(h.clock.now() + 10);
	}
	return h.reads[h.reads.length - 1];
}

/** A turn that has just ended, with its first read unanswered. */
function turnEnd(provider: AttentionProvider = "claude", startedAt = 0) {
	const h = harness(provider, startedAt);
	h.paint(WORKING[provider]);
	const read = settleIdle(h, provider);
	return { h, read };
}

const states = (h: Harness) => h.verdicts.map((v) => v.state);

describe("CandidateTracker replies", () => {
	it.each(PROVIDERS)(
		"a settled completion shows unknown until the reply arrives: %s",
		async (provider) => {
			const { h, read } = turnEnd(provider);
			const idle = h.tracker.current();
			expect(states(h)).toEqual(["working", "unknown"]);
			expect(idle.rule).toBe("turn-end.unverified");
			expect(read.window).toEqual({
				generation: 1,
				turn: 1,
				notBefore: 0,
				endedAt: idle.since,
			});
			await advance(h, 100);
			await answer(read, DONE);
			expect(h.tracker.current()).toEqual({
				state: "ready",
				rule: expect.stringMatching(/^intent\./),
				since: idle.since,
				emittedAt: idle.emittedAt + 100,
				generation: 1,
				turn: 1,
			});
			expect(JSON.stringify(h.verdicts)).not.toContain("Tests passed");
			expect(h.clock.pendingTimers()).toBe(0);
		},
	);

	it("a required question becomes conversational waiting and stays through silence", async () => {
		const { h, read } = turnEnd();
		await answer(read, QUESTION);
		expect(h.tracker.current().state).toBe("conversational-waiting");
		await advance(h, 100);
		h.clock.advanceTo(3_600_000);
		h.tracker.noteResize();
		h.clock.advanceTo(3_700_000);
		expect(states(h)).toEqual(["working", "unknown", "conversational-waiting"]);
		expect(h.reads).toHaveLength(1);
		expect(h.clock.pendingTimers()).toBe(0);
	});

	it("a reply of unclear intent is unknown", async () => {
		const { h, read } = turnEnd();
		await answer(read, completed("The build uses pnpm."));
		expect(h.tracker.current()).toMatchObject({
			state: "unknown",
			rule: expect.stringMatching(/^intent\./),
		});
	});

	it("an API error in the transcript is failed", async () => {
		const { h, read } = turnEnd();
		const { since } = h.tracker.current();
		await answer(read, { kind: "failed", startedAt: 0 });
		expect(h.tracker.current()).toMatchObject({
			state: "failed",
			rule: "reply.api-error",
			since,
		});
	});
});

describe("CandidateTracker reply retries", () => {
	it("retries until 1,900 ms and not after", async () => {
		const h = harness("claude");
		h.hooks.onRead = (read) => read.resolve(NOT_YET);
		h.paint(WORKING.claude);
		const first = settleIdle(h);
		const samples = h.samples.length;
		await advance(h, 10_000);
		expect(h.reads.map((r) => r.at - first.at)).toEqual(DUE);
		expect(h.tracker.current()).toMatchObject({
			state: "unknown",
			rule: "reply.no-end",
		});
		expect(h.samples).toHaveLength(samples);
		expect(h.clock.pendingTimers()).toBe(0);
	});

	it("applies a reply that arrives on a retry", async () => {
		const { h, read } = turnEnd();
		await answer(read, NOT_YET);
		expect(h.tracker.current().rule).toBe("turn-end.unverified");
		await advance(h, 250);
		await answer(h.reads[1], DONE);
		expect(h.tracker.current().state).toBe("ready");
		await advance(h, 5_000);
		expect(h.reads).toHaveLength(2);
	});

	it("an unusable reply is not retried", async () => {
		const { h, read } = turnEnd();
		await answer(read, { kind: "unusable", reason: "interrupted" });
		await advance(h, 5_000);
		expect(h.reads).toHaveLength(1);
		expect(h.tracker.current()).toMatchObject({
			state: "unknown",
			rule: "reply.interrupted",
		});
		expect(h.clock.pendingTimers()).toBe(0);
	});

	it("never reads twice at once and takes the next free multiple", async () => {
		const { h, read } = turnEnd();
		await advance(h, 600);
		expect(h.reads).toHaveLength(1);
		await answer(read, NOT_YET);
		await advance(h, 150);
		expect(h.reads.map((r) => r.at - read.at)).toEqual([0, 750]);
	});

	it("uses a result that arrives late from a read started in time", async () => {
		const { h, read } = turnEnd();
		await advance(h, 2_200);
		expect(h.reads).toHaveLength(1);
		await answer(read, DONE);
		expect(h.tracker.current().state).toBe("ready");
	});

	it("gives up on a late result that is still pending", async () => {
		const { h, read } = turnEnd();
		await advance(h, 2_100);
		await answer(read, NOT_YET);
		await advance(h, 3_000);
		expect(h.reads).toHaveLength(1);
		expect(h.tracker.current().rule).toBe("reply.no-end");
	});

	it("a retry woken a minute late reads nothing", async () => {
		const { h, read } = turnEnd();
		await answer(read, NOT_YET);
		h.clock.jumpTo(read.at + 60_000);
		await flush();
		expect(h.reads).toHaveLength(1);
		expect(h.tracker.current()).toMatchObject({
			state: "unknown",
			rule: "reply.no-end",
		});
		expect(h.clock.pendingTimers()).toBe(0);
	});

	it.each([
		[1_900, "ready"],
		[LAST_START, "ready"],
		[LAST_START + 1, "unknown"],
		[LAST_START + GRACE - 1, "unknown"],
	])(
		"the last read, woken at %i ms, leaves the turn %s",
		async (woken, state) => {
			const { h, read } = turnEnd();
			for (const [n, due] of DUE.slice(0, -1).entries()) {
				await advance(h, read.at + due - h.clock.now());
				await answer(h.reads[n], NOT_YET);
			}
			h.clock.jumpTo(read.at + woken);
			await flush();
			if (state === "ready") await answer(h.reads[DUE.length - 1], DONE);
			expect(h.reads).toHaveLength(DUE.length - (state === "ready" ? 0 : 1));
			expect(h.tracker.current()).toMatchObject({
				state,
				rule:
					state === "ready"
						? expect.stringMatching(/^intent\./)
						: "reply.no-end",
			});
			expect(h.clock.pendingTimers()).toBe(0);
		},
	);

	it.each([
		[1_920, [0, 1_750, 1_920]],
		[LAST_START, [0, 1_750, LAST_START]],
		[LAST_START + 1, [0, 1_750]],
	])(
		"after an answer at %i ms the reads are those at %j",
		async (answered, expected) => {
			const { h, read } = turnEnd();
			await advance(h, 1_700);
			await answer(read, NOT_YET);
			await advance(h, answered - 1_700);
			await answer(h.reads[1], NOT_YET);
			await advance(h, 3_000);
			await answer(h.reads.at(-1)!, NOT_YET);
			expect(h.reads.map((r) => r.at - read.at)).toEqual(expected);
		},
	);

	it.each([
		[GRACE - 1, "ready"],
		[GRACE, "unknown"],
		[60_000, "unknown"],
	])(
		"an answer %i ms past the last start, handled ahead of the timer, leaves the turn %s",
		async (late, state) => {
			const { h, read } = turnEnd();
			const { clock } = h;
			clock.now = () => read.at + LAST_START + late;
			await answer(read, DONE);
			expect(h.tracker.current().state).toBe(state);
			if (state === "unknown") {
				expect(h.tracker.current().rule).toBe("reply.read-timeout");
			}
			expect(clock.pendingTimers()).toBe(0);
		},
	);

	it.each([
		["the first read", 0],
		["a later read", 1],
	])("gives up when %s never settles", async (_, answered) => {
		const { h, read } = turnEnd();
		if (answered) {
			await answer(read, NOT_YET);
			await advance(h, DUE[1]!);
		}
		const hanging = h.reads[answered];
		const limit = read.at + LAST_START + GRACE;
		await advance(h, limit - 10 - h.clock.now());
		expect(h.tracker.current().rule).toBe("turn-end.unverified");
		await advance(h, 10);
		expect(h.tracker.current()).toMatchObject({
			state: "unknown",
			rule: "reply.read-timeout",
		});
		expect(h.clock.pendingTimers()).toBe(0);
		await answer(hanging, DONE);
		expect(h.tracker.current().rule).toBe("reply.read-timeout");
		expect(h.reads).toHaveLength(answered + 1);
	});

	it("a read started at the last moment has the grace to answer", async () => {
		const { h, read } = turnEnd();
		await answer(read, NOT_YET);
		h.clock.jumpTo(read.at + LAST_START);
		expect(h.reads).toHaveLength(2);
		await advance(h, GRACE - 1);
		expect(h.tracker.current().rule).toBe("turn-end.unverified");
		await advance(h, 1);
		expect(h.tracker.current().rule).toBe("reply.read-timeout");
	});

	it.each([
		[
			"a rejected read",
			(read: ReplyRead) => read.reject(new Error("secret text")),
		],
		[
			"a read that throws",
			() => {
				throw new Error("secret text");
			},
		],
	])("%s counts as pending", async (_, fail) => {
		const h = harness("claude");
		h.hooks.onRead = fail;
		h.paint(WORKING.claude);
		settleIdle(h);
		await advance(h, 5_000);
		expect(h.reads).toHaveLength(DUE.length);
		expect(h.tracker.current()).toMatchObject({
			state: "unknown",
			rule: "reply.read-failed",
		});
	});
});

const EVENTS: [string, (h: Harness) => void][] = [
	["new work", (h) => h.paint(WORKING.claude)],
	["a live dialog", (h) => h.paint(APPROVAL.claude)],
	["terminal exit", (h) => h.tracker.noteExit()],
	["shell return", (h) => h.paint(EXITED.claude)],
	["rebinding", (h) => h.tracker.noteRebound()],
	["dispose", (h) => h.tracker.dispose()],
];

describe("CandidateTracker stale replies", () => {
	it.each(EVENTS)("drops a late reply after %s", async (_, event) => {
		const { h, read } = turnEnd();
		event(h);
		const verdicts = h.verdicts.length;
		await answer(read, DONE);
		expect(h.verdicts).toHaveLength(verdicts);
		expect(states(h)).not.toContain("ready");
	});

	it.each(EVENTS)("%s ends a scheduled retry", async (name, event) => {
		const { h, read } = turnEnd();
		await answer(read, NOT_YET);
		event(h);
		if (name === "terminal exit" || name === "dispose") {
			expect(h.clock.pendingTimers()).toBe(0);
		}
		// The rebound screen settles idle again and is read anew, so look only
		// past the dropped retry's time and before that.
		const rebound = name === "rebinding";
		await advance(h, rebound ? 300 : 5_000);
		expect(h.reads).toHaveLength(1);
		if (!rebound) expect(h.clock.pendingTimers()).toBe(0);
	});

	it.each(["noteExit", "dispose"] as const)(
		"%s during a read leaves no timer",
		async (end) => {
			const { h, read } = turnEnd();
			h.tracker[end]();
			await answer(read, NOT_YET);
			expect(h.clock.pendingTimers()).toBe(0);
		},
	);

	it.each(["noteRebound", "dispose"] as const)(
		"reads nothing after %s from the unverified verdict",
		async (call) => {
			const h = harness("claude");
			h.hooks.onVerdict = (v) => {
				if (v.rule === "turn-end.unverified") h.tracker[call]();
			};
			h.paint(WORKING.claude);
			h.show(IDLE.claude);
			h.tracker.noteOutput();
			h.clock.advanceTo(h.clock.now() + 500);
			expect(h.reads).toEqual([]);
		},
	);

	it("a dialog sampled during the read never yields ready", async () => {
		const { h, read } = turnEnd();
		const before = h.verdicts.length;
		const t = h.clock.now();
		h.show(APPROVAL.claude);
		h.tracker.noteOutput();
		await advance(h, 150);
		await answer(read, DONE);
		await advance(h, 2_000);
		expect(h.verdicts.slice(before).map((v) => [v.state, v.emittedAt])).toEqual(
			[["explicit-waiting", t + 350]],
		);
	});

	it("a dialog not yet sampled never yields ready", async () => {
		const { h, read } = turnEnd();
		const t = h.clock.now();
		h.show(APPROVAL.claude);
		await answer(read, DONE);
		expect(states(h)).toEqual(["working", "unknown"]);
		await advance(h, 1_000);
		expect(h.verdicts.at(-1)).toMatchObject({
			state: "explicit-waiting",
			emittedAt: t + 250,
		});
		expect(states(h)).not.toContain("ready");
	});

	it("a missing frame at resolution yields nothing", async () => {
		const { h, read } = turnEnd();
		h.show(null);
		await answer(read, DONE);
		await advance(h, 100);
		expect(states(h)).toEqual(["working", "unknown"]);
		h.show(IDLE.claude);
		await advance(h, 1_000);
		expect(h.reads).toHaveLength(2);
		await answer(h.reads[1], DONE);
		expect(h.tracker.current()).toMatchObject({ state: "ready", turn: 1 });
	});

	it("checking the frame at resolution is not a sample", async () => {
		const { h, read } = turnEnd();
		const samples = h.samples.length;
		await answer(read, DONE);
		await advance(h, 1_000);
		expect(h.samples).toHaveLength(samples);
	});

	it("a reply resolving in the same tick as a sample yields to it", async () => {
		const { h, read } = turnEnd();
		h.show(APPROVAL.claude);
		h.tracker.noteOutput();
		read.resolve(DONE);
		// The sample runs before the reply's handler does.
		h.clock.advanceTo(h.clock.now() + 100);
		await advance(h, 1_000);
		expect(states(h)).toEqual(["working", "unknown", "explicit-waiting"]);
	});

	it.each([
		["unreadable", PICKER.claude],
		["missing", null],
	])(
		"a brief %s frame drops the read and the composer starts a new one",
		async (_, brief) => {
			const { h, read } = turnEnd();
			h.show(brief);
			h.tracker.noteOutput();
			await advance(h, 100);
			h.show(IDLE.claude);
			h.tracker.noteOutput();
			await advance(h, 1_000);
			expect(h.reads).toHaveLength(2);
			expect(h.reads[1].window).toEqual(read.window);
			await answer(read, DONE);
			expect(h.tracker.current().rule).toBe("turn-end.unverified");
			await answer(h.reads[1], QUESTION);
			expect(h.tracker.current().state).toBe("conversational-waiting");
		},
	);

	it("a read may go on for two seconds after the start of its own window", async () => {
		const { h, read } = turnEnd();
		const mayRead = (at: number) => {
			h.clock.jumpTo(at);
			return h.reads.map((r) => r.mayRead());
		};
		await answer(read, NOT_YET);
		await advance(h, DUE[1]!);
		expect(mayRead(read.at + 1_000)).toEqual([true, true]);
		h.show(PICKER.claude);
		h.tracker.noteOutput();
		await advance(h, 100);
		h.show(IDLE.claude);
		h.tracker.noteOutput();
		await advance(h, 100);
		const again = h.reads[2];
		expect(mayRead(read.at + LAST_START)).toEqual([true, true, true]);
		expect(mayRead(read.at + LAST_START + 1)).toEqual([false, false, true]);
		expect(mayRead(again.at + LAST_START)).toEqual([false, false, true]);
		expect(mayRead(again.at + LAST_START + 1)).toEqual([false, false, false]);
	});

	it("the new window has its own two seconds", async () => {
		const h = harness("claude");
		h.hooks.onRead = (read) => read.resolve(NOT_YET);
		h.paint(WORKING.claude);
		settleIdle(h);
		await advance(h, 1_500);
		h.show(PICKER.claude);
		h.tracker.noteOutput();
		await advance(h, 1_000);
		const dropped = h.reads.length;
		h.show(IDLE.claude);
		h.tracker.noteOutput();
		await advance(h, 5_000);
		const again = h.reads.slice(dropped);
		expect(again.map((r) => r.at - again[0].at)).toEqual(DUE);
	});

	it.each([
		["ready", DONE],
		["unknown", { kind: "unusable", reason: "refused" } as const],
	])(
		"a decided %s verdict survives a brief unreadable frame",
		async (state, reply) => {
			const { h, read } = turnEnd();
			await answer(read, reply);
			h.show(PICKER.claude);
			h.tracker.noteOutput();
			await advance(h, 100);
			h.show(IDLE.claude);
			h.tracker.noteOutput();
			await advance(h, 1_000);
			expect(h.reads).toHaveLength(1);
			expect(h.tracker.current().state).toBe(state);
		},
	);

	it("a decided verdict does not survive a new turn", async () => {
		const { h, read } = turnEnd();
		await answer(read, DONE);
		expect(h.paint(WORKING.claude)).toMatchObject({
			state: "working",
			turn: 2,
		});
		const next = settleIdle(h);
		expect(h.tracker.current().rule).toBe("turn-end.unverified");
		expect(next.window.turn).toBe(2);
	});

	it("a failed screen stops retries", async () => {
		const { h, read } = turnEnd();
		h.show(FAILED.claude);
		h.tracker.noteOutput();
		await advance(h, 1_000);
		expect(h.tracker.current().state).toBe("failed");
		await answer(read, NOT_YET);
		await advance(h, 5_000);
		expect(h.reads).toHaveLength(1);
		expect(h.tracker.current().state).toBe("failed");
		expect(h.clock.pendingTimers()).toBe(0);
	});

	it.each([
		["the older reply first", [0, 1]],
		["the newer reply first", [1, 0]],
	])("a reply for turn 1 cannot settle turn 2: %s", async (_, order) => {
		const { h } = turnEnd();
		h.paint(WORKING.claude);
		settleIdle(h);
		const replies = [DONE, QUESTION];
		for (const i of order) await answer(h.reads[i], replies[i]);
		expect(h.tracker.current()).toMatchObject({
			state: "conversational-waiting",
			turn: 2,
		});
		expect(states(h)).not.toContain("ready");
	});
});

describe("CandidateTracker reply windows", () => {
	it("starts no earlier than the tracker or the end of an earlier turn", () => {
		const { h, read } = turnEnd("claude", 500);
		expect(read.window.notBefore).toBe(500);
		h.paint(WORKING.claude);
		expect(settleIdle(h).window.notBefore).toBe(read.window.endedAt);
	});

	it("starts no earlier than the end of a failed turn", () => {
		const h = harness("claude");
		h.paint(WORKING.claude);
		const failed = h.paint(FAILED.claude);
		h.paint(WORKING.claude);
		expect(settleIdle(h).window).toMatchObject({
			turn: 2,
			notBefore: failed.since,
		});
	});

	it("starts no earlier than a start-up idle", () => {
		const h = harness("claude");
		const idle = h.paint(IDLE.claude);
		h.paint(WORKING.claude);
		expect(idle.since).toBeGreaterThan(0);
		expect(settleIdle(h).window.notBefore).toBe(idle.since);
	});

	it("starts no earlier than the failure of a carried turn", () => {
		const { h } = turnEnd();
		h.tracker.noteRebound();
		const failed = h.paint(FAILED.claude);
		h.paint(WORKING.claude);
		expect(settleIdle(h).window.notBefore).toBe(failed.since);
	});

	it("starts no earlier than the last agent exit", () => {
		const { h } = turnEnd();
		const exited = h.paint(EXITED.claude);
		h.paint(WORKING.claude);
		expect(settleIdle(h).window).toMatchObject({
			generation: 2,
			turn: 1,
			notBefore: exited.since,
		});
	});

	it("a finished turn is verified again after a long overlay", async () => {
		const { h } = turnEnd();
		h.paint(WORKING.claude);
		const read = settleIdle(h);
		await answer(read, DONE);
		h.show(PICKER.claude);
		h.tracker.noteOutput();
		await advance(h, 11_000);
		expect(h.tracker.current().state).toBe("unknown");
		const again = settleIdle(h);
		expect(again.window).toEqual({
			...read.window,
			endedAt: h.tracker.current().since,
		});
		await answer(again, DONE);
		expect(h.tracker.current()).toMatchObject({ state: "ready", turn: 2 });
	});

	it("rebinding withdraws a conversational verdict", async () => {
		const { h, read } = turnEnd();
		await answer(read, QUESTION);
		h.tracker.noteRebound();
		expect(h.tracker.current()).toMatchObject({
			state: "unknown",
			rule: "conversation.rebound",
		});
	});

	it.each([
		["during a read", false],
		["after its verdict", true],
	])(
		"rebinding %s reads the new conversation for the turn that just ended",
		async (_, answered) => {
			const { h } = turnEnd();
			h.paint(WORKING.claude);
			const read = settleIdle(h);
			if (answered) await answer(read, QUESTION);
			h.tracker.noteRebound();
			const again = settleIdle(h);
			expect(h.tracker.current().since).toBeGreaterThan(read.window.endedAt);
			expect(again.window).toEqual({
				generation: 2,
				turn: 1,
				notBefore: read.window.notBefore,
				endedAt: read.window.endedAt,
			});
			await answer(again, DONE);
			expect(h.tracker.current()).toMatchObject({
				state: "ready",
				generation: 2,
			});
		},
	);

	it("a second rebinding keeps the original end", () => {
		const { h, read } = turnEnd();
		h.tracker.noteRebound();
		h.tracker.noteRebound();
		expect(settleIdle(h).window).toMatchObject({
			generation: 3,
			endedAt: read.window.endedAt,
		});
	});

	it("a second rebinding after a settled end keeps the original end", () => {
		const { h, read } = turnEnd();
		h.tracker.noteRebound();
		settleIdle(h);
		h.tracker.noteRebound();
		expect(settleIdle(h).window).toMatchObject({
			generation: 3,
			endedAt: read.window.endedAt,
		});
	});

	it("a rebinding while the composer settles keeps the turn end", () => {
		const h = harness("claude");
		h.paint(WORKING.claude);
		h.show(IDLE.claude);
		h.tracker.noteOutput();
		h.clock.advanceTo(h.clock.now() + 200);
		h.tracker.noteRebound();
		h.tracker.noteRebound();
		expect(settleIdle(h).window).toMatchObject({ turn: 1, notBefore: 0 });
	});

	it("a rebinding during a turn leaves that turn readable", () => {
		const { h, read } = turnEnd();
		h.paint(WORKING.claude);
		h.tracker.noteRebound();
		h.clock.advanceTo(h.clock.now() + 1_000);
		expect(settleIdle(h).window).toMatchObject({
			generation: 2,
			turn: 1,
			notBefore: read.window.endedAt,
		});
	});

	it("work after a rebinding starts after the turn that had ended", () => {
		const { h, read } = turnEnd();
		h.tracker.noteRebound();
		h.paint(WORKING.claude);
		expect(settleIdle(h).window).toMatchObject({
			turn: 1,
			notBefore: read.window.endedAt,
		});
	});

	it.each([
		["a failure", FAILED.claude],
		["an exit", EXITED.claude],
	])("a rebinding after %s has no turn to read", (_, screen) => {
		const h = harness("claude");
		h.paint(WORKING.claude);
		h.paint(screen);
		h.tracker.noteRebound();
		h.clock.advanceTo(h.clock.now() + 1_000);
		expect(h.paint(IDLE.claude)).toMatchObject({ state: "idle", turn: 0 });
		expect(h.reads).toEqual([]);
	});

	it("without a binding the intent is unknown and the screen still works", async () => {
		const h = harness("claude");
		h.hooks.onRead = (read) =>
			read.resolve({ kind: "unusable", reason: "none" });
		h.paint(WORKING.claude);
		settleIdle(h);
		await advance(h, 100);
		expect(h.tracker.current()).toMatchObject({
			state: "unknown",
			rule: "reply.none",
		});
		expect(h.paint(APPROVAL.claude)).toMatchObject({
			state: "explicit-waiting",
		});
		expect(h.paint(WORKING.claude)).toMatchObject({ state: "working" });
	});
});
