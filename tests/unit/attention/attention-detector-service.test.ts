import { describe, expect, it } from "vitest";
import {
	AttentionDetectorService,
	type AttentionVerdictChange,
} from "../../../services/attention/attention-detector-service";
import {
	FakeClock,
	FakeMirror,
	IDLE,
	PERMISSION,
	SHELL_PROMPT,
	SPINNER,
} from "./helpers/fakes";

function setup(options?: { enabled?: boolean }) {
	const clock = new FakeClock();
	const mirrors = new Map<string, FakeMirror>();
	const service = new AttentionDetectorService({
		getMirror: (id) => mirrors.get(id),
		now: clock.now,
		setTimer: clock.setTimer,
		clearTimer: clock.clearTimer,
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
			verdict: { state: "working", source: "screen", rule: "claude.spinner" },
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
		expect(changes[1].verdict.rule).toBe("claude.dialog");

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
			verdict: { state: "working", rule: "claude.spinner" },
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

	it("drops every timer on dispose", () => {
		const { clock, service, addAgent, output } = setup();
		const mirror = addAgent("a", SPINNER);
		output("a", mirror, IDLE);
		service.dispose();
		expect(clock.pending).toBe(0);
	});
});
