import { describe, expect, it } from "vitest";
import { virtualClock } from "../../../scripts/attention-eval/lib/virtual-clock.js";
import {
	CandidateTracker,
	type SampleInfo,
} from "../../../services/attention/candidate-tracker.js";
import { readerFor } from "../../../services/attention/screen/index.js";
import type {
	AttentionProvider,
	AttentionVerdict,
	ScreenFrame,
} from "../../../services/attention/types.js";
import { loadIndex, loadScreen } from "./screen/load-screen.js";

function screen(provider: AttentionProvider, name: string): ScreenFrame {
	const fixture = loadIndex(provider).find((f) => f.name === name);
	if (!fixture) throw new Error(`no fixture ${name}`);
	return loadScreen(provider, fixture);
}

const PROVIDERS = ["claude", "codex"] as const;

const WORKING = {
	claude: screen("claude", "2-1-352-working-hook-userpromptsubmit"),
	codex: screen("codex", "working-0.160.0"),
};
const APPROVAL = {
	claude: screen("claude", "2-1-352-waiting-hook-permissionrequest-bash"),
	codex: screen("codex", "approval-command-0.172.0"),
};
const IDLE = {
	claude: screen("claude", "2-1-352-done-hook-stop"),
	codex: screen("codex", "idle-composer-0.172.0"),
};
const CANCELLED = {
	claude: screen("claude", "2-1-352-done-driver-pressed-esc-on-dialog"),
	codex: screen("codex", "idle-after-interrupt-0.160.0"),
};
const PICKER = {
	claude: screen("claude", "2-1-352-user-menu-model"),
	codex: screen("codex", "user-menu-model-0.150.0"),
};
const FAILED = {
	claude: screen("claude", "2-1-301-failed-hook-stopfailure"),
	codex: screen("codex", "error-0.172.0"),
};
const EXITED = {
	claude: screen("claude", "2-1-352-exited"),
	codex: screen("codex", "exited-0.172.0"),
};
/** A dialog that names neither a picker nor a request. */
const UNNAMED_DIALOG = screen(
	"claude",
	"2-1-118-waiting-driver-forced-dialog-auto-mode",
);
const BLANK: ScreenFrame = { ...IDLE.claude, lines: [], title: null };

/** `next` drawn under what `before` left on the screen. */
function below(before: ScreenFrame, next: ScreenFrame): ScreenFrame {
	const kept = before.lines.join("\n").trimEnd().split("\n");
	const lines = [...kept, ...next.lines];
	return {
		...next,
		lines,
		rows: lines.length,
		cursorRow: kept.length + next.cursorRow,
	};
}

function harness(provider: AttentionProvider, startedAt: number = 0) {
	const clock = virtualClock(startedAt);
	const verdicts: AttentionVerdict[] = [];
	const samples: SampleInfo[] = [];
	let frame: ScreenFrame | null = BLANK;
	const hooks: {
		onSample?: () => void;
		onVerdict?: (v: AttentionVerdict) => void;
	} = {};
	const tracker = new CandidateTracker({
		reader: readerFor(provider),
		readFrame: () => frame,
		clock,
		startedAt,
		onVerdict: (v) => {
			verdicts.push(v);
			hooks.onVerdict?.(v);
		},
		onSample: (s) => {
			samples.push(s);
			hooks.onSample?.();
		},
	});
	const show = (next: ScreenFrame | null) => {
		frame = next;
	};
	/** Paints `next`, announces it and lets it settle. */
	const paint = (next: ScreenFrame) => {
		show(next);
		tracker.noteOutput();
		clock.advanceTo(clock.now() + 1_000);
		return tracker.current();
	};
	const readTimes = () => samples.map((s) => s.at);
	return {
		clock,
		tracker,
		verdicts,
		samples,
		hooks,
		show,
		paint,
		readTimes,
	};
}

describe("CandidateTracker scheduling", () => {
	it("starts unknown and reads nothing until told to", () => {
		const h = harness("claude", 500);
		expect(h.tracker.current()).toEqual({
			state: "unknown",
			rule: "none",
			since: 500,
			emittedAt: 500,
			generation: 1,
			turn: 0,
		});
		h.clock.advanceTo(60_000);
		expect(h.samples).toEqual([]);
		expect(h.verdicts).toEqual([]);
		expect(h.clock.pendingTimers()).toBe(0);
	});

	it("samples 100 ms after the first output or resize", () => {
		const h = harness("claude");
		h.tracker.noteOutput();
		h.clock.advanceTo(99);
		expect(h.readTimes()).toEqual([]);
		h.clock.advanceTo(1_000);
		h.tracker.noteResize();
		h.clock.advanceTo(5_000);
		expect(h.readTimes()).toEqual([100, 1_100]);
		expect(h.samples.map((s) => s.dueAt)).toEqual([100, 1_100]);
	});

	it("continuous output cannot postpone a sample", () => {
		const h = harness("claude");
		for (let t = 0; t < 1_000; t += 10) {
			h.clock.setTimer(() => h.tracker.noteOutput(), t);
		}
		h.clock.advanceTo(999);
		expect(h.readTimes()).toEqual([
			100, 210, 320, 430, 540, 650, 760, 870, 980,
		]);
	});

	it("a silent terminal still settles at its deadline", () => {
		const h = harness("claude");
		h.show(APPROVAL.claude);
		h.tracker.noteOutput();
		h.clock.advanceTo(60_000);
		expect(h.verdicts).toMatchObject([
			{ state: "explicit-waiting", since: 100, emittedAt: 350 },
		]);
		expect(h.readTimes()).toEqual([100, 350]);
		expect(h.clock.pendingTimers()).toBe(0);
	});

	it.each(PROVIDERS)(
		"working at 0, approval at 50, stale deadline at 150: %s",
		(provider) => {
			const h = harness(provider);
			h.show(WORKING[provider]);
			h.tracker.noteOutput();
			h.clock.advanceTo(50);
			h.show(APPROVAL[provider]);
			h.tracker.noteOutput();
			h.clock.advanceTo(150);
			expect(h.verdicts).toEqual([]);
			h.clock.advanceTo(5_000);
			expect(h.verdicts.map((v) => [v.state, v.emittedAt])).toEqual([
				["explicit-waiting", 350],
			]);
		},
	);

	it("a deadline rereads the screen before accepting", () => {
		const h = harness("codex");
		h.show(WORKING.codex);
		h.tracker.noteOutput();
		h.clock.advanceTo(120);
		h.show(APPROVAL.codex);
		h.clock.advanceTo(5_000);
		expect(h.verdicts.map((v) => [v.state, v.emittedAt])).toEqual([
			["explicit-waiting", 400],
		]);
	});

	it("emittedAt includes sampling and settling", () => {
		const h = harness("codex");
		h.show(WORKING.codex);
		h.tracker.noteOutput();
		h.clock.advanceTo(5_000);
		expect(h.verdicts).toMatchObject([
			{ state: "working", since: 100, emittedAt: 150, turn: 1 },
		]);
	});
});

describe("CandidateTracker late wakes and missing frames", () => {
	it("a wake hours late does not accept the old candidate", () => {
		const h = harness("claude");
		h.show(APPROVAL.claude);
		h.tracker.noteOutput();
		h.clock.advanceTo(100);
		h.show(IDLE.claude);
		h.clock.jumpTo(10_800_000);
		expect(h.samples.at(-1)).toMatchObject({ dueAt: 350, at: 10_800_000 });
		h.clock.advanceTo(10_900_000);
		expect(h.verdicts).toMatchObject([
			{ state: "idle", since: 10_800_000, emittedAt: 10_800_400 },
		]);
	});

	it("output after a missed deadline does not move it", () => {
		const h = harness("claude");
		h.tracker.noteOutput();
		h.clock.setTimer(() => h.tracker.noteOutput(), 0);
		h.clock.jumpTo(50_000);
		expect(h.samples).toMatchObject([{ dueAt: 100, at: 50_000 }]);
	});

	it("a dialog pending when one sample failed is reported without output", () => {
		const h = harness("claude");
		h.show(APPROVAL.claude);
		h.tracker.noteOutput();
		h.clock.advanceTo(100);
		h.show(null);
		h.clock.advanceTo(350);
		h.show(APPROVAL.claude);
		h.clock.advanceTo(60_000);
		expect(h.readTimes()).toEqual([100, 350, 1_350, 1_600]);
		expect(h.samples[1].frame).toBeNull();
		expect(h.verdicts).toMatchObject([
			{ state: "explicit-waiting", since: 1_350, emittedAt: 1_600 },
		]);
	});

	it("keeps retrying every second, and output brings the sample forward", () => {
		const h = harness("claude");
		h.show(null);
		h.tracker.noteOutput();
		h.clock.advanceTo(3_200);
		h.tracker.noteResize();
		h.clock.advanceTo(3_300);
		expect(h.readTimes()).toEqual([100, 1_100, 2_100, 3_100, 3_300]);
		h.clock.advanceTo(4_250);
		h.tracker.noteOutput();
		h.clock.advanceTo(4_300);
		expect(h.readTimes().at(-1)).toBe(4_300);
		expect(h.verdicts).toEqual([]);
	});

	it.each(["noteExit", "dispose"] as const)(
		"%s ends the retries and leaves no timer",
		(end) => {
			const h = harness("claude");
			h.show(null);
			h.tracker.noteOutput();
			h.clock.advanceTo(1_500);
			h.tracker[end]();
			expect(h.clock.pendingTimers()).toBe(0);
			h.tracker.noteOutput();
			h.tracker.noteResize();
			h.tracker.noteRebound();
			expect(h.clock.pendingTimers()).toBe(0);
		},
	);
});

describe("CandidateTracker waits", () => {
	it("an initial idle composer is idle, not a turn end", () => {
		for (const provider of PROVIDERS) {
			const h = harness(provider);
			expect(h.paint(IDLE[provider])).toMatchObject({
				state: "idle",
				turn: 0,
			});
		}
	});

	it("an unanswered dialog survives an hour of silence and a resize", () => {
		const h = harness("claude");
		h.paint(APPROVAL.claude);
		h.clock.advanceTo(3_600_000);
		h.tracker.noteResize();
		h.clock.advanceTo(3_700_000);
		expect(h.verdicts).toHaveLength(1);
		expect(h.tracker.current().state).toBe("explicit-waiting");
	});

	it.each(PROVIDERS)(
		"approval, denial and cancellation each end the wait: %s",
		(provider) => {
			const outcomes = [
				[WORKING[provider], { state: "working" }],
				[IDLE[provider], { state: "unknown", rule: "turn-end.unverified" }],
				[
					CANCELLED[provider],
					{ state: "unknown", rule: "turn-end.unverified" },
				],
			] as const;
			for (const [after, expected] of outcomes) {
				const h = harness(provider);
				h.paint(WORKING[provider]);
				expect(h.paint(APPROVAL[provider]).state).toBe("explicit-waiting");
				expect(h.paint(after)).toMatchObject({ ...expected, turn: 1 });
			}
		},
	);

	it("withdraws at 10 s without new output", () => {
		const h = harness("claude");
		h.paint(APPROVAL.claude);
		h.show(PICKER.claude);
		h.tracker.noteOutput();
		h.clock.advanceTo(11_099);
		expect(h.tracker.current().state).toBe("explicit-waiting");
		h.clock.advanceTo(60_000);
		expect(h.verdicts.at(-1)).toMatchObject({
			state: "unknown",
			rule: "claude.user-menu",
			since: 1_100,
			emittedAt: 11_100,
		});
		expect(h.clock.pendingTimers()).toBe(0);
	});

	it("Claude: an approval after idle is a wait even if no spinner was sampled; a picker is not", () => {
		const startUp = harness("claude");
		startUp.paint(IDLE.claude);
		expect(startUp.paint(APPROVAL.claude)).toMatchObject({
			state: "explicit-waiting",
			turn: 1,
		});

		const afterTurn = harness("claude");
		afterTurn.paint(WORKING.claude);
		afterTurn.paint(IDLE.claude);
		expect(afterTurn.paint(APPROVAL.claude)).toMatchObject({
			state: "explicit-waiting",
			turn: 2,
		});

		for (const menu of [PICKER.claude, UNNAMED_DIALOG]) {
			const h = harness("claude");
			h.paint(IDLE.claude);
			h.paint(menu);
			h.clock.advanceTo(60_000);
			expect(h.verdicts.map((v) => v.state)).toEqual(["idle", "unknown"]);
			expect(h.verdicts[1]).toMatchObject({ emittedAt: 11_100, turn: 0 });
		}
	});

	it("a start-up dialog opens no turn", () => {
		const h = harness("claude");
		expect(h.paint(UNNAMED_DIALOG)).toMatchObject({
			state: "explicit-waiting",
			turn: 0,
		});
		expect(h.paint(IDLE.claude)).toMatchObject({ state: "idle", turn: 0 });
	});
});

describe("CandidateTracker turns", () => {
	it.each(PROVIDERS)("work after a finished turn is a new turn: %s", (p) => {
		const h = harness(p);
		expect(h.paint(WORKING[p])).toMatchObject({ state: "working", turn: 1 });
		expect(h.paint(IDLE[p])).toMatchObject({
			state: "unknown",
			rule: "turn-end.unverified",
			turn: 1,
		});
		expect(h.paint(WORKING[p])).toMatchObject({
			state: "working",
			turn: 2,
			generation: 1,
		});
	});

	it("a finished turn is unverified again after a withdrawal", () => {
		const h = harness("claude");
		h.paint(WORKING.claude);
		h.paint(IDLE.claude);
		h.paint(PICKER.claude);
		h.clock.advanceTo(30_000);
		expect(h.paint(IDLE.claude)).toMatchObject({
			state: "unknown",
			rule: "turn-end.unverified",
			turn: 1,
		});
		expect(h.verdicts.map((v) => v.rule)).toEqual([
			"claude.spinner",
			"turn-end.unverified",
			"claude.user-menu",
			"turn-end.unverified",
		]);
	});

	it("a start-up idle is idle again after a withdrawal", () => {
		const h = harness("claude");
		h.paint(IDLE.claude);
		h.paint(PICKER.claude);
		h.clock.advanceTo(30_000);
		expect(h.paint(IDLE.claude)).toMatchObject({ state: "idle", turn: 0 });
		expect(h.verdicts.map((v) => v.state)).toEqual(["idle", "unknown", "idle"]);
	});

	it("work seen again after a withdrawal stays in its turn", () => {
		const h = harness("claude");
		h.paint(WORKING.claude);
		h.paint(PICKER.claude);
		h.clock.advanceTo(30_000);
		expect(h.paint(WORKING.claude)).toMatchObject({
			state: "working",
			turn: 1,
		});
	});

	it.each(PROVIDERS)(
		"a failure closes its turn and the idle after it is idle: %s",
		(p) => {
			const h = harness(p);
			h.paint(WORKING[p]);
			expect(h.paint(FAILED[p])).toMatchObject({ state: "failed", turn: 1 });
			expect(h.paint(IDLE[p])).toMatchObject({ state: "idle", turn: 1 });
			expect(h.paint(WORKING[p])).toMatchObject({ turn: 2 });
		},
	);

	it("a request after a failed turn belongs to a new turn", () => {
		const h = harness("claude");
		h.paint(WORKING.claude);
		h.paint(FAILED.claude);
		expect(h.paint(APPROVAL.claude)).toMatchObject({
			state: "explicit-waiting",
			turn: 2,
		});
	});
});

describe("CandidateTracker exit and rebinding", () => {
	it.each(PROVIDERS)(
		"shell return and terminal exit withdraw at once: %s",
		(provider) => {
			const shell = harness(provider);
			shell.paint(WORKING[provider]);
			shell.show(EXITED[provider]);
			shell.tracker.noteOutput();
			shell.clock.advanceTo(1_100);
			expect(shell.tracker.current()).toMatchObject({
				state: "unknown",
				rule: `${provider}.exited`,
				emittedAt: 1_100,
				generation: 2,
				turn: 0,
			});
			expect(shell.clock.pendingTimers()).toBe(0);

			const pty = harness(provider);
			pty.paint(WORKING[provider]);
			pty.tracker.noteExit();
			expect(pty.tracker.current()).toMatchObject({
				state: "unknown",
				rule: "terminal.exit",
				emittedAt: 1_000,
				generation: 2,
				turn: 0,
			});
			expect(pty.clock.pendingTimers()).toBe(0);
		},
	);

	it("one exit seen on the screen and from the PTY is one generation", () => {
		const h = harness("claude");
		h.paint(WORKING.claude);
		h.paint(EXITED.claude);
		h.tracker.noteOutput();
		h.tracker.noteExit();
		h.tracker.noteExit();
		h.clock.advanceTo(60_000);
		expect(h.tracker.current().generation).toBe(2);
		expect(h.verdicts.map((v) => v.generation)).toEqual([1, 2]);
		expect(h.clock.pendingTimers()).toBe(0);
	});

	it("tracks a new agent in the same terminal after a screen exit", () => {
		const h = harness("claude");
		h.paint(WORKING.claude);
		h.paint(EXITED.claude);
		expect(h.paint(IDLE.claude)).toMatchObject({
			state: "idle",
			generation: 2,
			turn: 0,
		});
		expect(h.paint(WORKING.claude)).toMatchObject({ turn: 1 });
		h.tracker.noteExit();
		expect(h.tracker.current()).toMatchObject({ generation: 3, turn: 0 });
	});

	it("rebinding withdraws at once and samples the screen afresh", () => {
		const h = harness("claude");
		h.paint(WORKING.claude);
		h.tracker.noteRebound();
		expect(h.tracker.current()).toEqual({
			state: "unknown",
			rule: "conversation.rebound",
			since: 1_000,
			emittedAt: 1_000,
			generation: 2,
			turn: 0,
		});
		h.clock.advanceTo(5_000);
		expect(h.tracker.current()).toMatchObject({
			state: "working",
			emittedAt: 1_100,
			generation: 2,
			turn: 1,
		});
	});

	it("rebinding drops a pending change", () => {
		const h = harness("claude");
		h.show(APPROVAL.claude);
		h.tracker.noteOutput();
		h.clock.advanceTo(200);
		h.tracker.noteRebound();
		h.clock.advanceTo(5_000);
		expect(h.verdicts.map((v) => [v.state, v.emittedAt])).toEqual([
			["unknown", 200],
			["explicit-waiting", 550],
		]);
	});

	it("reports each rebinding, also while already unknown", () => {
		const h = harness("claude");
		h.tracker.noteRebound();
		h.tracker.noteRebound();
		expect(h.verdicts.map((v) => v.generation)).toEqual([2, 3]);
	});
});

describe("CandidateTracker rebinding after an exit", () => {
	it.each(PROVIDERS)("does not report that exit again: %s", (provider) => {
		const h = harness(provider);
		h.paint(WORKING[provider]);
		h.paint(EXITED[provider]);
		h.tracker.noteRebound();
		h.clock.advanceTo(h.clock.now() + 1_000);
		h.tracker.noteRebound();
		h.clock.advanceTo(h.clock.now() + 1_000);
		expect(h.paint(IDLE[provider])).toMatchObject({
			state: "idle",
			generation: 4,
		});
		expect(h.verdicts.map((v) => [v.state, v.generation])).toEqual([
			["working", 1],
			["unknown", 2],
			["unknown", 3],
			["unknown", 4],
			["idle", 4],
		]);
	});

	it.each(PROVIDERS)(
		"takes a new agent drawn before the exit screen is read again: %s",
		(provider) => {
			const h = harness(provider);
			h.paint(EXITED[provider]);
			h.tracker.noteRebound();
			expect(h.paint(APPROVAL[provider])).toMatchObject({
				state: "explicit-waiting",
				generation: 3,
			});
		},
	);

	it.each(PROVIDERS)(
		"keeps one generation while the old exit line is above the new agent: %s",
		(provider) => {
			const command: ScreenFrame = {
				...BLANK,
				lines: ["$ resume"],
				cursorRow: 0,
			};
			const starting = below(EXITED[provider], command);
			expect(readerFor(provider).read(starting).state).toBe("exited");

			const h = harness(provider);
			h.paint(EXITED[provider]);
			h.tracker.noteRebound();
			h.paint(starting);
			expect(h.paint(below(starting, IDLE[provider]))).toMatchObject({
				state: "idle",
				generation: 3,
			});
		},
	);

	it.each([
		["before the new agent settles", false],
		["after the new agent settled", true],
	])("a PTY exit ends the new binding %s", (_, settled) => {
		const h = harness("claude");
		h.paint(EXITED.claude);
		h.tracker.noteRebound();
		h.clock.advanceTo(h.clock.now() + 1_000);
		if (settled) h.paint(IDLE.claude);
		h.tracker.noteExit();
		expect(h.tracker.current()).toMatchObject({
			state: "unknown",
			rule: "terminal.exit",
			generation: 4,
		});
		expect(h.clock.pendingTimers()).toBe(0);
	});
});

describe("CandidateTracker callbacks", () => {
	it("fires nothing after dispose", () => {
		const h = harness("claude");
		h.show(APPROVAL.claude);
		h.tracker.noteOutput();
		h.clock.advanceTo(100);
		h.tracker.dispose();
		h.tracker.noteExit();
		h.clock.advanceTo(60_000);
		expect(h.samples).toHaveLength(1);
		expect(h.verdicts).toEqual([]);
		expect(h.clock.pendingTimers()).toBe(0);
	});

	it("gives no verdict when disposed from onSample", () => {
		const h = harness("claude");
		h.hooks.onSample = () => h.tracker.dispose();
		h.show(WORKING.claude);
		h.tracker.noteOutput();
		h.clock.advanceTo(60_000);
		expect(h.verdicts).toEqual([]);
		expect(h.clock.pendingTimers()).toBe(0);
	});

	it("leaves no timer when disposed from onVerdict", () => {
		const h = harness("claude");
		h.hooks.onVerdict = () => h.tracker.dispose();
		h.show(WORKING.claude);
		h.tracker.noteOutput();
		h.clock.advanceTo(60_000);
		expect(h.verdicts).toHaveLength(1);
		expect(h.clock.pendingTimers()).toBe(0);
	});

	it("does not judge a frame read before a rebinding from onSample", () => {
		const h = harness("claude");
		h.hooks.onSample = () => {
			h.hooks.onSample = undefined;
			h.tracker.noteRebound();
		};
		h.show(WORKING.claude);
		h.tracker.noteOutput();
		h.clock.advanceTo(100);
		expect(h.verdicts.map((v) => v.state)).toEqual(["unknown"]);
		h.clock.advanceTo(200);
		expect(h.tracker.current()).toMatchObject({
			state: "working",
			emittedAt: 200,
		});
	});
});
