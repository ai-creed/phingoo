import { describe, expect, it } from "vitest";
import {
	AttentionDetectorService,
	type AttentionAdapterSource,
	type AttentionVerdictChange,
} from "../../../services/attention/attention-detector-service";
import {
	FakeClock,
	FakeMirror,
	fakeAdapter,
	fakeAdapters,
	IDLE,
	PERMISSION,
	SHELL_PROMPT,
	SPINNER,
} from "./helpers/fakes";

function setup(options?: {
	enabled?: boolean;
	adapters?: AttentionAdapterSource;
}) {
	const clock = new FakeClock();
	const mirrors = new Map<string, FakeMirror>();
	const service = new AttentionDetectorService({
		getMirror: (id) => mirrors.get(id),
		now: clock.now,
		setTimer: clock.setTimer,
		clearTimer: clock.clearTimer,
		adapters: options?.adapters ?? fakeAdapters(),
		sampleIntervalMs: 100,
		enabled: options?.enabled,
	});
	const changes: AttentionVerdictChange[] = [];
	service.onVerdict((c) => changes.push(c));
	const addAgent = (id: string, screen = "", cwd = `/repo/${id}`) => {
		const mirror = new FakeMirror(screen);
		mirrors.set(id, mirror);
		service.track({
			terminalSessionId: id,
			command: "claude",
			label: "claude",
			provider: "claude",
			worktreeId: `wt-${id}`,
			cwd,
		});
		return mirror;
	};
	/** New bytes arrived and the screen now shows `screen`. */
	const output = (id: string, mirror: FakeMirror, screen: string) => {
		mirror.setScreen(screen);
		service.noteOutput(id);
	};
	const states = () => changes.map((c) => c.verdict.state);
	return { clock, mirrors, service, changes, addAgent, output, states };
}

describe("AttentionDetectorService", () => {
	it("does nothing at all for sessions that are not agents", () => {
		const { clock, service, mirrors, changes } = setup();
		const shell = new FakeMirror(SHELL_PROMPT);
		mirrors.set("shell", shell);
		for (let i = 0; i < 50; i++) service.noteOutput("shell");
		clock.advance(10_000);
		expect(clock.pending).toBe(0);
		expect(shell.reads).toBe(0);
		expect(changes).toEqual([]);
		expect(service.size).toBe(0);
	});

	it("reads the screen that is already there when an agent is first tracked", () => {
		const { clock, changes, addAgent } = setup();
		addAgent("a", SPINNER);
		clock.advance(0);
		expect(changes).toHaveLength(1);
		expect(changes[0]).toMatchObject({
			key: "a",
			terminalSessionId: "a",
			worktreeId: "wt-a",
			adapterId: "claude",
			previousState: "unknown",
			hadTurn: true,
			verdict: { state: "working", source: "screen", rule: "fake.spin" },
		});
	});

	it("coalesces a burst of output into one sample per interval", () => {
		const { clock, service, addAgent } = setup();
		const mirror = addAgent("a", SPINNER);
		clock.advance(0);
		const before = mirror.reads;
		for (let i = 0; i < 40; i++) service.noteOutput("a");
		expect(clock.pending).toBe(1);
		clock.advance(99);
		expect(mirror.reads).toBe(before);
		clock.advance(1);
		expect(mirror.reads).toBe(before + 1);
		// A second burst a moment later is a new sample, again just one.
		for (let i = 0; i < 40; i++) service.noteOutput("a");
		clock.advance(100);
		expect(mirror.reads).toBe(before + 2);
	});

	it("follows working -> waiting -> working -> done and emits only changes", () => {
		const { clock, changes, addAgent, output, states } = setup();
		const mirror = addAgent("a", SPINNER);
		clock.advance(0);

		output("a", mirror, PERMISSION);
		clock.advance(100); // sampled, but waiting has to settle first
		expect(states()).toEqual(["working"]);
		clock.advance(250);
		expect(states()).toEqual(["working", "waiting"]);
		expect(changes[1].verdict.detail).toBe("Do you want to proceed?");
		expect(changes[1].verdict.rule).toBe("fake.ask");

		// The same dialog repainting is not a change.
		output("a", mirror, PERMISSION);
		clock.advance(1000);
		expect(states()).toEqual(["working", "waiting"]);

		output("a", mirror, SPINNER); // answered
		clock.advance(100);
		expect(states()).toEqual(["working", "waiting", "working"]);

		output("a", mirror, IDLE);
		clock.advance(100);
		expect(states()).toHaveLength(3); // done must outlast the settle time
		clock.advance(900);
		expect(states()).toEqual(["working", "waiting", "working", "done"]);
		expect(changes[3].hadTurn).toBe(true);
		expect(changes[3].previousState).toBe("working");
	});

	it("holds no timer while a session is silent and settled", () => {
		const { clock, addAgent, output } = setup();
		const mirror = addAgent("a", SPINNER);
		clock.advance(0);
		expect(clock.pending).toBe(0);
		output("a", mirror, IDLE);
		clock.advance(100);
		// Silent now, but a settle deadline is pending: exactly one timer.
		expect(clock.pending).toBe(1);
		clock.advance(900);
		expect(clock.pending).toBe(0);
		const reads = mirror.reads;
		clock.advance(3_600_000);
		expect(mirror.reads).toBe(reads);
		expect(clock.pending).toBe(0);
	});

	it("marks done before any turn as hadTurn=false", () => {
		const { clock, changes, addAgent } = setup();
		addAgent("a", IDLE);
		clock.advance(1000);
		expect(changes).toHaveLength(1);
		expect(changes[0].verdict.state).toBe("done");
		expect(changes[0].hadTurn).toBe(false);
	});

	it("stays unknown (no verdict) on a screen the adapter does not recognize", () => {
		const { clock, changes, addAgent } = setup();
		addAgent("a", SHELL_PROMPT);
		clock.advance(5000);
		expect(changes).toEqual([]);
		expect(clock.pending).toBe(0);
	});

	it("emits the lifecycle verdict on exit and stops tracking", () => {
		const { clock, service, changes, addAgent, output } = setup();
		const mirror = addAgent("a", SPINNER);
		clock.advance(0);
		output("a", mirror, IDLE);
		service.noteExit("a", 2);
		expect(changes.at(-1)).toMatchObject({
			terminalSessionId: "a",
			verdict: {
				state: "failed",
				source: "lifecycle",
				rule: "lifecycle.exit-nonzero",
			},
		});
		expect(service.isTracked("a")).toBe(false);
		expect(clock.pending).toBe(0);
		// Late output for the dead session is ignored.
		service.noteOutput("a");
		expect(clock.pending).toBe(0);
	});

	it("re-reads the screen after a resize", () => {
		const { clock, service, addAgent, states } = setup();
		const mirror = addAgent("a", SPINNER);
		clock.advance(0);
		mirror.cols = 60;
		mirror.rows = 16;
		mirror.setScreen(PERMISSION);
		service.noteResize("a");
		clock.advance(100 + 250);
		expect(states()).toEqual(["working", "waiting"]);
	});

	it("picks up a replaced mirror on the next sample and survives a missing one", () => {
		const { clock, service, mirrors, addAgent, states } = setup();
		addAgent("a", SPINNER);
		clock.advance(0);
		mirrors.delete("a"); // disposed / not there
		service.noteOutput("a");
		clock.advance(100);
		expect(states()).toEqual(["working"]);
		mirrors.set("a", new FakeMirror(PERMISSION)); // replacement
		service.noteOutput("a");
		clock.advance(100 + 250);
		expect(states()).toEqual(["working", "waiting"]);
	});

	it("survives a mirror that throws while being read", () => {
		const { clock, service, mirrors, addAgent, states } = setup();
		addAgent("a", SPINNER);
		clock.advance(0);
		mirrors.set("a", {
			cols: 80,
			rows: 24,
			altScreen: false,
			get buffer(): never {
				throw new Error("disposed");
			},
		} as unknown as FakeMirror);
		service.noteOutput("a");
		expect(() => clock.advance(100)).not.toThrow();
		expect(states()).toEqual(["working"]);
	});

	it("withdraws with an unknown verdict when a session is untracked", () => {
		const { clock, service, changes, addAgent } = setup();
		addAgent("a", SPINNER);
		clock.advance(0);
		service.untrack("a");
		expect(changes.at(-1)?.verdict.state).toBe("unknown");
		expect(changes.at(-1)?.previousState).toBe("working");
		expect(clock.pending).toBe(0);
	});

	it("keeps the adapter sticky but upgrades from the generic fallback", () => {
		const { clock, service, mirrors, changes } = setup();
		mirrors.set("a", new FakeMirror(SPINNER));
		service.track({
			terminalSessionId: "a",
			command: null,
			label: "zsh",
			provider: null,
			worktreeId: "wt",
			cwd: "/repo",
		});
		clock.advance(0);
		service.track({
			terminalSessionId: "a",
			command: null,
			label: "claude",
			provider: "claude",
			worktreeId: "wt",
			cwd: "/repo",
		});
		clock.advance(0);
		// Same state as the generic reader saw: nothing new to announce.
		expect(changes).toHaveLength(1);
		expect(service.snapshot("a")).toMatchObject({
			adapterId: "claude",
			verdict: { state: "working", rule: "fake.spin" },
		});
		// A later title change does not swap the adapter under a live state.
		service.track({
			terminalSessionId: "a",
			command: null,
			label: "git pull",
			provider: "claude",
			worktreeId: "wt",
			cwd: "/repo",
		});
		expect(service.snapshot("a")?.adapterId).toBe("claude");
	});

	it("resolves the adapter from the provider when the command is a wrapper", () => {
		const { clock, service, mirrors, changes } = setup();
		mirrors.set("a", new FakeMirror(SPINNER));
		service.track({
			terminalSessionId: "a",
			command: "whisper collab mount claude",
			label: "whisper",
			provider: "claude",
			worktreeId: "wt",
			cwd: "/repo",
		});
		clock.advance(0);
		expect(changes[0].adapterId).toBe("claude");
	});

	describe("signals", () => {
		const needsInput = (at: number) =>
			({
				source: "hook",
				kind: "needs-input",
				at,
				detail: "Allow Bash(rm -rf build)?",
			}) as const;

		it("delivers a hook signal by terminal session id", () => {
			const { clock, service, changes, addAgent } = setup();
			addAgent("a", SPINNER);
			clock.advance(0);
			clock.advance(500);
			const result = service.pushSignal(
				{ terminalSessionId: "a" },
				needsInput(clock.now()),
			);
			expect(result).toEqual({ delivered: true, to: "session", key: "a" });
			expect(changes.at(-1)?.verdict).toMatchObject({
				state: "waiting",
				source: "hook",
				rule: "hook.needs-input",
				detail: "Allow Bash(rm -rf build)?",
			});
		});

		it("rejects a signal for a session it does not track", () => {
			const { service } = setup();
			expect(
				service.pushSignal({ terminalSessionId: "nope" }, needsInput(1)),
			).toEqual({ delivered: false, reason: "unknown-session" });
		});

		it("routes a cwd signal to the one agent session running there", () => {
			const { clock, service, changes, addAgent } = setup();
			addAgent("a", SPINNER, "/repo/wt-a");
			addAgent("b", SPINNER, "/repo/wt-b");
			clock.advance(0);
			clock.advance(500);
			const result = service.pushSignal(
				{ cwd: "/repo/wt-b/packages/app/" },
				needsInput(clock.now()),
			);
			expect(result).toEqual({ delivered: true, to: "session", key: "b" });
			expect(changes.at(-1)?.terminalSessionId).toBe("b");
			expect(service.current("a")?.state).toBe("working");
		});

		it("refuses to guess between two agents in the same directory", () => {
			const { clock, service, changes, addAgent } = setup();
			addAgent("a", SPINNER, "/repo/wt");
			addAgent("b", SPINNER, "/repo/wt");
			clock.advance(0);
			const before = changes.length;
			expect(service.pushSignal({ cwd: "/repo/wt" }, needsInput(5))).toEqual({
				delivered: false,
				reason: "ambiguous-cwd",
			});
			expect(changes).toHaveLength(before);
			expect(service.size).toBe(2);
		});

		it("keeps an external session per cwd for agents with no pty here", () => {
			const { clock, service, changes } = setup();
			const first = service.pushSignal(
				{ cwd: "/elsewhere/project" },
				{ source: "hook", kind: "turn-start", at: clock.now(), detail: null },
				{ adapterId: "claude" },
			);
			expect(first).toEqual({
				delivered: true,
				to: "external",
				key: "cwd:/elsewhere/project",
			});
			expect(changes.at(-1)).toMatchObject({
				terminalSessionId: null,
				cwd: "/elsewhere/project",
				adapterId: "claude",
				verdict: { state: "working" },
			});
			clock.advance(1000);
			service.pushSignal(
				{ cwd: "/elsewhere/project" },
				needsInput(clock.now()),
			);
			expect(changes.at(-1)?.verdict.state).toBe("waiting");
			// No pty, no screen: an external session never holds a timer.
			expect(clock.pending).toBe(0);
			service.pushSignal(
				{ cwd: "/elsewhere/project" },
				{ source: "hook", kind: "session-end", at: clock.now(), detail: null },
			);
			expect(changes.at(-1)?.verdict.state).toBe("unknown");
			expect(service.size).toBe(0);
		});

		it("lets the screen override a hook once the screen changes later", () => {
			const { clock, service, addAgent, output, states } = setup();
			const mirror = addAgent("a", SPINNER);
			clock.advance(0);
			clock.advance(500);
			service.pushSignal({ terminalSessionId: "a" }, needsInput(clock.now()));
			output("a", mirror, IDLE);
			clock.advance(100 + 900);
			expect(states()).toEqual(["working", "waiting", "done"]);
		});
	});

	describe("enable / disable", () => {
		it("does no work while disabled and starts reading when enabled", () => {
			const { clock, service, changes, addAgent } = setup({ enabled: false });
			const mirror = addAgent("a", SPINNER);
			service.noteOutput("a");
			clock.advance(5000);
			expect(mirror.reads).toBe(0);
			expect(clock.pending).toBe(0);
			expect(changes).toEqual([]);
			service.setEnabled(true);
			clock.advance(0);
			expect(changes.map((c) => c.verdict.state)).toEqual(["working"]);
		});

		it("withdraws every verdict when switched off", () => {
			const { clock, service, addAgent, output, states } = setup();
			const mirror = addAgent("a", SPINNER);
			clock.advance(0);
			output("a", mirror, IDLE);
			service.setEnabled(false);
			expect(states()).toEqual(["working", "unknown"]);
			expect(clock.pending).toBe(0);
			clock.advance(5000);
			expect(states()).toEqual(["working", "unknown"]);
		});
	});

	describe("the agent left (shell prompt came back)", () => {
		it("withdraws once the screen has read unknown for 10 s, with no further output", () => {
			const { clock, changes, addAgent, output, states } = setup();
			const mirror = addAgent("a", SPINNER);
			clock.advance(0);
			output("a", mirror, IDLE);
			clock.advance(1_000);
			expect(states()).toEqual(["working", "done"]);

			// The CLI quits; the login shell prints its prompt and goes quiet.
			output("a", mirror, SHELL_PROMPT);
			clock.advance(100);
			expect(states()).toEqual(["working", "done"]);
			// One timer waits for the deadline; nothing polls in between.
			expect(clock.pending).toBe(1);
			const reads = mirror.reads;
			clock.advance(9_999);
			expect(mirror.reads).toBe(reads);
			expect(states()).toEqual(["working", "done"]);
			clock.advance(1);
			expect(mirror.reads).toBe(reads + 1);
			expect(states()).toEqual(["working", "done", "unknown"]);
			expect(changes[2]).toMatchObject({
				key: "a",
				terminalSessionId: "a",
				previousState: "done",
				verdict: { state: "unknown", source: "none" },
			});
			// Still tracked (the renderer still lists it), but idle again.
			expect(clock.pending).toBe(0);
		});

		it("withdraws a stale waiting while shell output keeps reading unknown", () => {
			const { clock, addAgent, output, states } = setup();
			const mirror = addAgent("a", PERMISSION);
			clock.advance(300);
			expect(states()).toEqual(["waiting"]);
			for (let t = 0; t < 11_000; t += 500) {
				output("a", mirror, `${SHELL_PROMPT}ls\nfile-${t}`);
				clock.advance(500);
			}
			expect(states()).toEqual(["waiting", "unknown"]);
		});

		it("keeps the verdict when a recognized screen returns in time", () => {
			const { clock, addAgent, output, states } = setup();
			const mirror = addAgent("a", SPINNER);
			clock.advance(0);
			output("a", mirror, "some output the adapter does not know");
			clock.advance(9_000);
			output("a", mirror, SPINNER);
			clock.advance(100);
			expect(clock.pending).toBe(0);
			clock.advance(60_000);
			expect(states()).toEqual(["working"]);
		});

		it("starts clean when the next agent appears in the same terminal", () => {
			const { clock, changes, addAgent, output, states } = setup();
			const mirror = addAgent("a", SPINNER);
			clock.advance(0);
			output("a", mirror, SHELL_PROMPT);
			clock.advance(10_100);
			expect(states()).toEqual(["working", "unknown"]);
			// A fresh agent at its first prompt: not a finished turn.
			output("a", mirror, IDLE);
			clock.advance(1_000);
			expect(states()).toEqual(["working", "unknown", "done"]);
			expect(changes[2].hadTurn).toBe(false);
			expect(changes[2].previousState).toBe("unknown");
		});

		it("never withdraws an agent whose screen the adapter has not read yet", () => {
			const { clock, service, addAgent, output, states } = setup();
			const mirror = addAgent("a", SHELL_PROMPT);
			clock.advance(100);
			// Hooks are the only evidence for this one.
			service.pushSignal(
				{ terminalSessionId: "a" },
				{ source: "hook", kind: "needs-input", at: clock.time, detail: "ok?" },
			);
			for (let t = 0; t < 30_000; t += 1_000) {
				output("a", mirror, `unrecognized ${t}`);
				clock.advance(1_000);
			}
			expect(states()).toEqual(["waiting"]);
			expect(clock.pending).toBe(0);
		});

		it("a hook signal restarts the clock", () => {
			const { clock, service, addAgent, output, states } = setup();
			const mirror = addAgent("a", SPINNER);
			clock.advance(0);
			output("a", mirror, "unrecognized");
			clock.advance(8_000);
			service.pushSignal(
				{ terminalSessionId: "a" },
				{ source: "hook", kind: "tool-start", at: clock.time, detail: null },
			);
			clock.advance(9_000);
			expect(states()).toEqual(["working"]);
			clock.advance(1_000);
			expect(states()).toEqual(["working", "unknown"]);
		});

		it("withdraws at once on the agent's own session-end hook", () => {
			const { clock, service, addAgent, states } = setup();
			addAgent("a", PERMISSION);
			clock.advance(300);
			const result = service.pushSignal(
				{ terminalSessionId: "a" },
				{ source: "hook", kind: "session-end", at: clock.time, detail: null },
			);
			expect(result).toMatchObject({ delivered: true, to: "session" });
			expect(states()).toEqual(["waiting", "unknown"]);
			expect(service.isTracked("a")).toBe(true);
			expect(clock.pending).toBe(0);
		});

		it("can be switched off", () => {
			const clock = new FakeClock();
			const mirror = new FakeMirror(SPINNER);
			const service = new AttentionDetectorService({
				getMirror: () => mirror,
				now: clock.now,
				setTimer: clock.setTimer,
				clearTimer: clock.clearTimer,
				adapters: fakeAdapters(),
				unknownWithdrawMs: 0,
			});
			const seen: string[] = [];
			service.onVerdict((c) => seen.push(c.verdict.state));
			service.track({
				terminalSessionId: "a",
				command: "claude",
				label: "claude",
				provider: "claude",
				worktreeId: null,
				cwd: null,
			});
			clock.advance(0);
			mirror.setScreen(SHELL_PROMPT);
			service.noteOutput("a");
			clock.advance(60_000);
			expect(seen).toEqual(["working"]);
			expect(clock.pending).toBe(0);
		});
	});

	describe("external sessions owned elsewhere", () => {
		it("does not create cwd sessions when externalSessions is off", () => {
			const clock = new FakeClock();
			const service = new AttentionDetectorService({
				getMirror: () => undefined,
				now: clock.now,
				setTimer: clock.setTimer,
				clearTimer: clock.clearTimer,
				adapters: fakeAdapters(),
				externalSessions: false,
			});
			expect(
				service.pushSignal(
					{ cwd: "/elsewhere" },
					{ source: "hook", kind: "needs-input", at: 1, detail: null },
				),
			).toEqual({ delivered: false, reason: "unknown-session" });
			expect(service.size).toBe(0);
		});

		it("does not route another CLI's cwd signal to this CLI's terminal", () => {
			const { service, addAgent, states } = setup();
			addAgent("a", "", "/repo/wt-a");
			const needsInput = {
				source: "hook" as const,
				kind: "needs-input" as const,
				at: 1,
				detail: null,
			};
			// Codex reporting from the directory of a Claude Code terminal is
			// some other agent: an external session, not this terminal.
			expect(
				service.pushSignal({ cwd: "/repo/wt-a" }, needsInput, {
					adapterId: "codex",
				}),
			).toMatchObject({ delivered: true, to: "external" });
			expect(
				service.pushSignal({ cwd: "/repo/wt-a" }, needsInput, {
					adapterId: "claude",
				}),
			).toMatchObject({ delivered: true, to: "session", key: "a" });
			expect(states()).toEqual(["waiting", "waiting"]);
		});

		it("knows which working directories its own agent terminals cover", () => {
			const { service, addAgent } = setup();
			addAgent("a", "", "/repo/wt-a");
			expect(service.ownsAgentAt("/repo/wt-a")).toBe(true);
			expect(service.ownsAgentAt("/repo/wt-a/packages/x/", "claude")).toBe(
				true,
			);
			expect(service.ownsAgentAt("/repo/wt-a", "codex")).toBe(false);
			expect(service.ownsAgentAt("/repo/wt-ab")).toBe(false);
			expect(service.ownsAgentAt("/repo")).toBe(false);
		});
	});

	it("hands every adapter flag to the core: a menu on an idle agent is not waiting when the adapter says so", () => {
		// Regression: the service runs the core on a wrapper of the adapter,
		// and the wrapper used to copy fields one by one, dropping
		// `waitingOnlyAfterWork` — the guard never ran in the app.
		const { clock, addAgent, output, states } = setup({
			adapters: fakeAdapters([
				fakeAdapter("claude", { waitingOnlyAfterWork: true }),
			]),
		});
		const mirror = addAgent("a", SPINNER);
		clock.advance(0);
		output("a", mirror, IDLE);
		clock.advance(1000);
		expect(states()).toEqual(["working", "done"]);
		// The user opens a picker at the idle prompt.
		output("a", mirror, PERMISSION);
		clock.advance(100);
		// An ignored menu has no deadline: the session holds no timer for it.
		expect(clock.pending).toBe(0);
		clock.advance(60_000);
		expect(states()).toEqual(["working", "done"]);
		// After real work the same screen is a real question.
		output("a", mirror, SPINNER);
		clock.advance(100);
		output("a", mirror, PERMISSION);
		clock.advance(350);
		expect(states()).toEqual(["working", "done", "working", "waiting"]);
	});

	describe("terminal state reports (OSC 7501)", () => {
		it("follows the agent's own reports, after the core's hold time, with one timer", () => {
			const { clock, service, changes, addAgent, states } = setup();
			addAgent("a", SHELL_PROMPT);
			clock.advance(0);
			expect(clock.pending).toBe(0);

			service.noteTerminalState("a", "state=working:app=codex");
			expect(states()).toEqual([]);
			expect(clock.pending).toBe(1);
			clock.advance(149);
			expect(states()).toEqual([]);
			clock.advance(1);
			expect(states()).toEqual(["working"]);
			expect(changes[0]).toMatchObject({
				hadTurn: true,
				verdict: { source: "terminal", rule: "terminal.turn-start" },
			});
			expect(clock.pending).toBe(0);

			// Blocked is believed at once and carries the CLI's own question.
			service.noteTerminalState(
				"a",
				"state=blocked:kind=permission:app=qwen-code:msg=UGVybWlzc2lvbiBuZWVkZWQ6IFdyaXRlRmlsZQ==",
			);
			expect(states()).toEqual(["working", "waiting"]);
			expect(changes[1].verdict.detail).toBe("Permission needed: WriteFile");

			service.noteTerminalState("a", "state=working:app=qwen-code");
			clock.advance(150);
			// `done` for an instant before a tool call is never reported.
			service.noteTerminalState("a", "state=done:app=qwen-code");
			clock.advance(300);
			service.noteTerminalState("a", "state=working:app=qwen-code");
			clock.advance(5000);
			expect(states()).toEqual(["working", "waiting", "working"]);
			expect(clock.pending).toBe(0);

			service.noteTerminalState("a", "state=done:app=qwen-code");
			clock.advance(400);
			expect(states()).toEqual(["working", "waiting", "working", "done"]);
		});

		it("ignores reports of untracked sessions, the query, and everything while disabled", () => {
			const { clock, service, addAgent, states } = setup();
			service.noteTerminalState("nobody", "state=blocked:app=codex");
			addAgent("a", SHELL_PROMPT);
			clock.advance(0);
			service.noteTerminalState("a", "?");
			expect(clock.pending).toBe(0);
			service.setEnabled(false);
			service.noteTerminalState("a", "state=blocked:app=codex");
			clock.advance(1000);
			expect(states()).toEqual([]);
			expect(service.size).toBe(1);
		});

		it("keeps a failure when the CLI goes idle after an error, until the next turn", () => {
			const { clock, service, addAgent, states } = setup();
			addAgent("a", SHELL_PROMPT);
			clock.advance(0);
			service.noteTerminalState("a", "state=working:app=codex");
			clock.advance(150);
			service.noteTerminalState("a", "state=error:app=codex");
			service.noteTerminalState("a", "state=idle:app=codex");
			clock.advance(10_000);
			expect(states()).toEqual(["working", "failed"]);
			service.noteTerminalState("a", "state=working:app=codex");
			clock.advance(150);
			expect(states()).toEqual(["working", "failed", "working"]);
		});
	});

	it("drops every timer on dispose", () => {
		const { clock, service, addAgent, output } = setup();
		const mirror = addAgent("a", SPINNER);
		output("a", mirror, IDLE);
		service.dispose();
		expect(clock.pending).toBe(0);
	});
});
