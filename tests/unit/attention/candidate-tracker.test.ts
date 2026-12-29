import { describe, expect, it } from "vitest";
import { readerFor } from "../../../services/attention/screen/index.js";
import type {
	AttentionProvider,
	ScreenFrame,
} from "../../../services/attention/types.js";
import {
	loadIndex,
	loadScreen,
	type ScreenFixture,
} from "./screen/load-screen.js";
import {
	APPROVAL,
	below,
	BLANK,
	CANCELLED,
	type DrawnFrame,
	EXITED,
	FAILED,
	harness,
	IDLE,
	PICKER,
	PROVIDERS,
	UNNAMED_DIALOG,
	WORKING,
} from "./tracker-harness.js";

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

	it.each([
		[
			"background tasks",
			[
				" Background tasks",
				" 2 active shells",
				"",
				" ❯ npm run dev (running)",
				"   npm test (running)",
				"",
				" ↑/↓ to select · Enter to view · x to stop · Esc to close",
			],
		],
		[
			"MCP servers",
			[
				" Manage MCP servers",
				" 2 servers",
				"",
				" ❯ github · connected",
				"   linear · failed",
			],
		],
		[
			"sessions",
			[
				" Resume session",
				"",
				" ❯ Fix the login test",
				"   2 hours ago · 14 messages",
				"",
				"   Add a dark theme",
				"   yesterday · 80 messages",
				"",
				" Type to search",
			],
		],
	])("Claude: a panel of %s is no wait, whenever it is opened", (_, panel) => {
		const lines = ["● Working on it.", "", "─".repeat(120), ...panel];
		const cursorRow = lines.findIndex((line) => line.includes("❯"));
		const opened = { ...BLANK, lines, cursorRow, cursorCol: 1 };
		for (const before of [[], [WORKING], [IDLE], [WORKING, IDLE]]) {
			const h = harness("claude");
			for (const screen of before) h.paint(screen.claude);
			h.paint(opened);
			h.clock.advanceTo(h.clock.now() + 60_000);
			const states = h.verdicts.map((v) => v.state);
			expect(states).not.toContain("explicit-waiting");
			expect(h.tracker.current().state).toBe("unknown");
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

/** What a shell shows once a command has printed `screen` under `before`. */
function printed(
	before: ScreenFrame,
	screen: ScreenFrame,
	prompt: string,
): ScreenFrame {
	const shown = screen.lines.join("\n").trimEnd().split("\n");
	const lines = ["$ cat build.log", ...shown, prompt];
	return below(before, {
		...screen,
		lines,
		cursorRow: lines.length - 1,
		cursorCol: prompt.length,
		title: null,
	});
}

const DIALOGS_AND_FAILURES = PROVIDERS.flatMap((provider) =>
	loadIndex(provider)
		.filter((f) => ["waiting", "menu", "failed"].includes(f.expect.state))
		.map(
			(fixture) =>
				[fixture.name, provider, loadScreen(provider, fixture)] as const,
		),
);

describe("CandidateTracker dialogs and failures after an exit", () => {
	it.each(DIALOGS_AND_FAILURES)(
		"%s printed by a shell command is not believed: %s",
		(_, provider, dialog) => {
			for (const prompt of ["$ ", ""]) {
				for (const before of [EXITED[provider], BLANK]) {
					const h = harness(provider);
					h.paint(WORKING[provider]);
					h.paint(EXITED[provider]);
					h.paint(before);
					h.paint(printed(before, dialog, prompt));
					h.clock.advanceTo(h.clock.now() + 60_000);
					expect(h.verdicts.map((v) => v.rule)).toEqual([
						expect.any(String),
						`${provider}.exited`,
					]);
					expect(h.clock.pendingTimers()).toBe(0);
				}
			}
		},
	);

	it("the input box that Claude left does not make a printed dialog a wait", () => {
		const left = loadIndex("claude").find((f) => f.name === "2-1-301-exited");
		const exit = loadScreen("claude", left as ScreenFixture);
		for (const [name, provider, dialog] of DIALOGS_AND_FAILURES) {
			if (provider !== "claude") continue;
			const h = harness("claude");
			h.paint(WORKING.claude);
			h.paint(exit);
			h.paint(printed(exit, dialog, ""));
			h.paint(printed(BLANK, dialog, ""));
			expect(
				h.verdicts.map((v) => v.state),
				name,
			).toEqual(["working", "unknown"]);
		}
	});

	it.each(
		PROVIDERS.flatMap((p) => [
			[p, "idle", IDLE[p]] as const,
			[p, "working", WORKING[p]] as const,
		]),
	)(
		"%s started again asks once its %s screen was seen",
		(provider, state, live) => {
			const h = harness(provider);
			h.paint(WORKING[provider]);
			h.paint(EXITED[provider]);
			h.paint(BLANK);
			expect(h.paint(live)).toMatchObject({ state, generation: 2 });
			expect(h.paint(APPROVAL[provider])).toMatchObject({
				state: "explicit-waiting",
				generation: 2,
				turn: 1,
			});
		},
	);

	it.each(PROVIDERS)("%s launched again may open on a dialog", (provider) => {
		for (const before of [EXITED[provider], BLANK]) {
			const h = harness(provider);
			h.paint(WORKING[provider]);
			h.paint(EXITED[provider]);
			h.paint(before);
			h.tracker.noteLaunch();
			h.paint(before);
			expect(h.paint(APPROVAL[provider])).toMatchObject({
				state: "explicit-waiting",
				generation: 2,
			});
		}
	});
});

const RULE = "─".repeat(100);

/** `text` with the cursor at its end, as a shell leaves it. */
function shell(text: string): ScreenFrame {
	const lines = text.split("\n");
	return {
		...BLANK,
		lines,
		cursorRow: lines.length - 1,
		cursorCol: lines[lines.length - 1].length,
	};
}

describe("CandidateTracker exits that come together with a shell's output", () => {
	const EXIT_LINE = {
		claude: "claude --resume 0f9a1c2e-1234-4abc-8def-0123456789ab",
		codex:
			"To continue this session, run codex resume 0f9a1c2e-1234-4abc-8def-0123456789ab",
	};
	const ROWS = 60;
	const textOf = ({ lines }: ScreenFrame) =>
		lines.join("\n").trimEnd().split("\n");

	/** The last rows of everything printed so far, on a terminal of one size. */
	function view(lines: readonly string[], cursor?: ScreenFrame): DrawnFrame {
		const top = Math.max(0, lines.length - ROWS);
		const last = lines.length - 1;
		const own = cursor ? textOf(cursor).length - 1 - cursor.cursorRow : 0;
		return {
			...BLANK,
			top,
			cols: 100,
			rows: ROWS,
			lines: lines.slice(top),
			cursorRow: last - top - own,
			cursorCol: cursor ? cursor.cursorCol : lines[last].length,
		};
	}

	const TAILS: [string, (p: AttentionProvider) => string[]][] = [
		["nothing", () => [""]],
		["a prompt", () => ["$ "]],
		["Codex's mark as the prompt", () => ["› "]],
		["Codex's mark and a command", () => ["› npm test"]],
		["Claude's mark as the prompt", () => ["❯ "]],
		["Claude's mark under a rule", () => ["─".repeat(80), "❯ "]],
		[
			"a printed status line",
			() => ["• Working (3s • esc to interrupt)", "✽ Crafting… (6s)", "$ "],
		],
		["a printed dialog", (p) => ["$ cat a", ...textOf(APPROVAL[p]), ""]],
		["a printed idle screen", (p) => ["$ cat a", ...textOf(IDLE[p]), ""]],
	];

	it.each(PROVIDERS)(
		"%s that leaves a prompt of its own mark behind has left",
		(provider) => {
			const h = harness(provider);
			h.paint(IDLE[provider]);
			const text = [...textOf(EXITED[provider]), "› "].join("\n");
			expect(h.paint(shell(text)).rule).toBe(`${provider}.exited`);
			h.paint(printed(BLANK, APPROVAL[provider], ""));
			expect(h.tracker.current().rule).toBe(`${provider}.exited`);
		},
	);

	it.each(
		PROVIDERS.flatMap((p) =>
			TAILS.map(([name, tail]) => [p, name, tail] as const),
		),
	)("%s has left, whatever came with its exit: %s", (provider, _, tail) => {
		const resumed = [EXIT_LINE[provider], "$ resume it"];
		let seen = 0;
		for (const old of [[], resumed, [...resumed, ...resumed]]) {
			for (const between of [0, 1, 10, 11, 12, 13, 30, 50]) {
				const h = harness(provider);
				const live = [...old, ...textOf(IDLE[provider])];
				expect(h.paint(view(live, IDLE[provider])).state).toBe("idle");
				const output = Array.from({ length: between }, (_, i) => `file ${i}`);
				const left = [
					...live,
					EXIT_LINE[provider],
					"$ ls",
					...output,
					...tail(provider),
				];
				const at = `${old.length} old lines, ${between} between`;
				// An exit line that no sample saw cannot tell anything.
				if (live.length < left.length - ROWS) continue;
				seen++;
				expect(h.paint(view(left)), at).toMatchObject({
					state: "unknown",
					rule: `${provider}.exited`,
					generation: 2,
				});
				const later = [...left, "$ cat b", ...textOf(APPROVAL[provider]), ""];
				h.paint(view(later));
				h.clock.advanceTo(h.clock.now() + 60_000);
				expect(h.verdicts, at).toHaveLength(2);

				const again = [...later, "$ resume it", ...textOf(IDLE[provider])];
				expect(h.paint(view(again, IDLE[provider])), at).toMatchObject({
					state: "idle",
					generation: 2,
				});
			}
		}
		expect(seen).toBeGreaterThan(5);
	});

	it.each(PROVIDERS)(
		"%s has left when an old exit line scrolls away as the new one comes",
		(provider) => {
			const live = textOf(IDLE[provider]);
			const dialog = ["$ cat b", ...textOf(APPROVAL[provider]), ""];
			for (const header of [0, 1, 2, 4]) {
				// The lines below are the same each time: a prompt of several lines.
				const prompt = Array.from({ length: header }, (_, i) => `~/work ${i}`);
				const exit = [EXIT_LINE[provider], ...prompt];
				const old = [...exit, "$ resume it", ...live];
				for (const command of ["$ cat listing", "$ resume it"]) {
					// The new line ends up on every row, the old one's included.
					for (let output = 0; output < ROWS - exit.length; output++) {
						const h = harness(provider);
						h.paint(view(old, IDLE[provider]));
						const more = Array.from({ length: output }, (_, i) => `file ${i}`);
						const left = [...old, ...exit, command, ...more];
						const at = `${header} lines, ${command}, ${output} rows`;
						expect(h.paint(view(left)).rule, at).toBe(`${provider}.exited`);
						h.paint(view([...left, ...dialog]));
						expect(h.verdicts, at).toHaveLength(2);
					}
				}
			}
		},
	);

	const NARROW: [AttentionProvider, string][] = [
		["claude", EXIT_LINE.claude],
		["claude", EXIT_LINE.claude.replace("--", "--model opus --")],
		["codex", EXIT_LINE.codex],
		["codex", "Disconnected from this task. Any running work continues."],
	];
	it.each(NARROW)("%s has left in a narrow pane: %s", (provider, exit) => {
		/** As a terminal breaks its lines: a space at the break is not seen. */
		const wrapped = (lines: readonly string[], cols: number) =>
			lines.flatMap((line) =>
				(line.match(new RegExp(`.{1,${cols}}`, "g")) ?? [""]).map((row) =>
					row.trimEnd(),
				),
			);
		for (let cols = 20; cols <= 60; cols++) {
			const live = IDLE[provider].lines.map((line) => line.slice(0, cols));
			const idle = { ...IDLE[provider], cols, lines: live };
			const command = ["$ cat b", ...textOf(APPROVAL[provider]), ""];
			// Its last frame stays above the line or is cleared.
			for (const above of [textOf(idle), []]) {
				for (const output of [0, 20]) {
					const h = harness(provider);
					h.paint({ ...view(textOf(idle), idle), cols });
					const { generation } = h.tracker.current();
					const files = Array.from({ length: output }, () => "a file");
					const printed = wrapped([exit, ...files, "$ "], cols);
					const left = [...above, ...printed];
					const at = `${cols} columns, ${above.length} above, ${output} below`;
					expect(h.paint({ ...view(left), cols }), at).toMatchObject({
						rule: `${provider}.exited`,
						generation: generation + 1,
					});
					const later = [...left, ...wrapped(command, cols)];
					h.paint({ ...view(later), cols });
					h.clock.advanceTo(h.clock.now() + 60_000);
					expect(h.tracker.current().rule, at).toBe(`${provider}.exited`);
				}
			}
		}
	});

	it.each(PROVIDERS)(
		"%s started again before its exit was sampled is a new agent",
		(provider) => {
			const h = harness(provider);
			const live = textOf(IDLE[provider]);
			h.paint(view(live, IDLE[provider]));
			const again = [...live, EXIT_LINE[provider], "$ resume it", ...live];
			expect(h.paint(view(again, IDLE[provider]))).toMatchObject({
				state: "idle",
				generation: 2,
			});
			expect(h.verdicts[1].rule).toBe(`${provider}.exited`);
		},
	);

	it.each(PROVIDERS)(
		"an old exit line does not end %s while its screen cannot be read",
		(provider) => {
			for (const between of [0, 5, 20]) {
				const h = harness(provider);
				const old = [
					EXIT_LINE[provider],
					"$ resume it",
					...Array.from({ length: between }, () => "welcome"),
				];
				const live = [...old, ...textOf(IDLE[provider])];
				h.paint(view(live, IDLE[provider]));
				h.paint(view([...old, "", "redrawing"]));
				const redrawn = Array.from({ length: 20 }, () => "redrawing");
				h.paint(view([...old, ...redrawn]));
				expect(h.verdicts.map((v) => v.generation)).toEqual([1]);
			}
		},
	);
});

describe("CandidateTracker shell prompts that look like a composer", () => {
	const PROMPTS = [
		["codex", "alone", "› "],
		["codex", "with a command", "› npm test"],
		["codex", "with a command's output", "› npm test\n  2 passed\n"],
		["codex", "with output like a footer", "› git log\n\n  a message\n"],
		["codex", "under output", "› ls\nREADME.md\n› "],
		["codex", "under a command without output", "› cd repo\n› "],
		["codex", "with a right-hand part", `› ${" ".repeat(40)}main`],
		[
			"codex",
			"under a printed status line",
			"• Working (12s • esc to interrupt)\n\n› ",
		],
		[
			"codex",
			"under the composer that was left",
			`${IDLE.codex.lines.join("\n").trimEnd()}\n› `,
		],
		["claude", "under a rule", `${RULE}\n❯ `],
		["claude", "with a command", `${RULE}\n❯ npm test`],
		["claude", "with a command's output", `${RULE}\n❯ ls\n${RULE}\n❯ `],
		["claude", "with a rule in the output", `${RULE}\n❯ cat a\n${RULE}\n`],
		["claude", "with a running command", `${RULE}\n❯ ls\na\n${RULE}\n❯ x\n\n`],
		[
			"claude",
			"under a printed spinner",
			`✽ Crafting… (6s · ↓ 7 tokens)\n${RULE}\n❯ `,
		],
		[
			"claude",
			"under the box that was left",
			`${IDLE.claude.lines.join("\n").trimEnd()}\n${RULE}\n❯ `,
		],
	] as const;

	it.each(PROMPTS)("after an exit, %s: %s", (provider, _, text) => {
		const h = harness(provider);
		h.paint(IDLE[provider]);
		h.paint(EXITED[provider]);
		const left = h.verdicts.length;
		h.paint(shell(text));
		h.paint(printed(BLANK, APPROVAL[provider], ""));
		h.clock.advanceTo(h.clock.now() + 60_000);
		expect(h.verdicts.slice(left)).toEqual([]);
	});

	it.each(PROMPTS)("before any agent, %s: %s", (provider, _, text) => {
		for (const launched of [false, true]) {
			const h = harness(provider);
			if (launched) h.tracker.noteLaunch(0);
			h.paint(shell(text));
			h.clock.advanceTo(h.clock.now() + 60_000);
			expect(h.verdicts).toEqual([]);
		}
	});

	it.each(PROVIDERS)(
		"the first composer of %s is idle, also after an exit",
		(provider) => {
			const h = harness(provider);
			expect(h.paint(IDLE[provider])).toMatchObject({ state: "idle" });
			h.paint(EXITED[provider]);
			h.paint(shell("$ "));
			expect(h.paint(IDLE[provider])).toMatchObject({
				state: "idle",
				generation: 2,
			});
			expect(h.paint(APPROVAL[provider])).toMatchObject({
				state: "explicit-waiting",
			});
		},
	);

	/** What each CLI may draw first, up to its whole composer. */
	const upTo = (screen: ScreenFrame, ...row: string[]): ScreenFrame => ({
		...screen,
		lines: [...screen.lines.slice(0, screen.cursorRow), ...row],
	});
	const HALF_DRAWN = {
		codex: [
			upTo(IDLE.codex, "› "),
			upTo(IDLE.codex, IDLE.codex.lines[IDLE.codex.cursorRow]),
		],
		claude: [
			upTo(IDLE.claude),
			upTo(IDLE.claude, IDLE.claude.lines[IDLE.claude.cursorRow]),
		],
	};

	it.each(PROVIDERS)(
		"%s is idle from its first whole composer on, not from a half-drawn one",
		(provider) => {
			for (const again of [false, true]) {
				const h = harness(provider);
				if (again) {
					h.paint(IDLE[provider]);
					h.paint(EXITED[provider]);
				}
				const before = h.verdicts.length;
				for (const part of HALF_DRAWN[provider]) h.paint(part);
				expect(h.verdicts).toHaveLength(before);
				const whole = h.clock.now();
				expect(h.paint(IDLE[provider])).toMatchObject({
					state: "idle",
					since: whole + 100,
				});
			}
		},
	);

	it.each(PROVIDERS)(
		"the half-drawn composer of a known %s ends its turn",
		(provider) => {
			const h = harness(provider);
			h.paint(WORKING[provider]);
			h.paint(HALF_DRAWN[provider][1]);
			expect(h.reads).toHaveLength(1);
			// The same agent, whatever conversation it holds now.
			h.tracker.noteRebound();
			h.clock.advanceTo(h.clock.now() + 1_000);
			expect(h.tracker.current().rule).toBe("turn-end.unverified");
		},
	);
});

describe("CandidateTracker launches", () => {
	it.each([
		["a line", 500, 500],
		["no line", undefined, 0],
	])(
		"a launch known by %s bounds the next turn at %s",
		(_, lineAt, notBefore) => {
			const h = harness("claude");
			h.clock.advanceTo(600);
			h.tracker.noteLaunch(lineAt);
			h.paint(WORKING.claude);
			expect(h.tracker.openTurn()).toMatchObject({ turn: 1, notBefore });
		},
	);

	it("a launch line never lowers the bound set by the last exit", () => {
		const h = harness("claude");
		h.paint(WORKING.claude);
		const { since } = h.paint(EXITED.claude);
		h.tracker.noteLaunch(since - 1);
		h.paint(WORKING.claude);
		expect(h.tracker.openTurn()).toMatchObject({ notBefore: since });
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

describe("CandidateTracker open turn", () => {
	it("has none before work, at a start-up idle or at a start-up dialog", () => {
		const h = harness("claude");
		expect(h.tracker.openTurn()).toBeNull();
		h.paint(IDLE.claude);
		expect(h.tracker.openTurn()).toBeNull();
		const dialog = harness("claude");
		dialog.paint(APPROVAL.claude);
		expect(dialog.tracker.openTurn()).toBeNull();
	});

	it("starts at the turn's first settled state and keeps it", () => {
		const h = harness("claude", 500);
		const working = h.paint(WORKING.claude);
		const open = {
			generation: 1,
			turn: 1,
			startedAt: working.since,
			notBefore: 500,
		};
		expect(h.tracker.openTurn()).toEqual(open);
		h.paint(APPROVAL.claude);
		h.paint(WORKING.claude);
		expect(h.tracker.openTurn()).toEqual(open);
	});

	it.each([
		["an end", IDLE.claude],
		["a failure", FAILED.claude],
		["an exit", EXITED.claude],
	])("has none after %s", (_, screen) => {
		const h = harness("claude");
		h.paint(WORKING.claude);
		h.paint(screen);
		expect(h.tracker.openTurn()).toBeNull();
	});

	it("has none after a rebinding until work is seen again", () => {
		const h = harness("claude");
		h.paint(WORKING.claude);
		h.tracker.noteRebound();
		expect(h.tracker.openTurn()).toBeNull();
		h.paint(WORKING.claude);
		expect(h.tracker.openTurn()).toMatchObject({ generation: 2, turn: 1 });
	});
});

describe("CandidateTracker generation count", () => {
	it("goes on from a given start", () => {
		const h = harness("claude", 0, 4);
		expect(h.tracker.current().generation).toBe(4);
		expect(h.paint(WORKING.claude)).toMatchObject({ generation: 4, turn: 1 });
		h.tracker.noteRebound();
		expect(h.tracker.current().generation).toBe(5);
	});
});

describe("CandidateTracker throwing dependencies", () => {
	const boom = () => {
		throw new Error("secret text");
	};

	it.each(["onReadFrame", "onJudge", "onSample"] as const)(
		"%s throwing costs no later sample",
		(hook) => {
			const h = harness("claude");
			h.hooks[hook] = boom;
			h.show(WORKING.claude);
			h.tracker.noteOutput();
			expect(() => h.clock.advanceTo(100)).not.toThrow();
			h.hooks[hook] = undefined;
			h.clock.advanceTo(2_000);
			expect(h.tracker.current().state).toBe("working");
		},
	);

	it("a frame that cannot be read by throwing counts as unreadable", () => {
		const h = harness("claude");
		h.hooks.onReadFrame = boom;
		h.tracker.noteOutput();
		h.clock.advanceTo(1_100);
		expect(h.samples.map((s) => [s.at, s.frame])).toEqual([
			[100, null],
			[1_100, null],
		]);
		expect(h.clock.pendingTimers()).toBe(1);
	});

	it("a throwing verdict listener stops neither sampling nor any call", () => {
		const h = harness("claude");
		h.hooks.onVerdict = boom;
		expect(() => h.paint(WORKING.claude)).not.toThrow();
		expect(() => h.paint(APPROVAL.claude)).not.toThrow();
		expect(h.tracker.current().state).toBe("explicit-waiting");
		expect(() => h.paint(IDLE.claude)).not.toThrow();
		expect(h.reads).toHaveLength(1);
		expect(() => h.tracker.noteRebound()).not.toThrow();
		expect(() => h.tracker.noteExit()).not.toThrow();
	});

	it.each(["onReadFrame", "onJudge"] as const)(
		"%s throwing when a reply arrives leaves the end to be read again",
		async (hook) => {
			const h = harness("claude");
			h.paint(WORKING.claude);
			h.show(IDLE.claude);
			h.tracker.noteOutput();
			h.clock.advanceTo(h.clock.now() + 1_000);
			h.hooks[hook] = boom;
			h.reads[0].resolve({ kind: "failed", startedAt: 0 });
			await new Promise((resolve) => setImmediate(resolve));
			expect(h.tracker.current().rule).toBe("turn-end.unverified");
			h.hooks[hook] = undefined;
			h.clock.advanceTo(h.clock.now() + 2_000);
			expect(h.reads).toHaveLength(2);
		},
	);
});
