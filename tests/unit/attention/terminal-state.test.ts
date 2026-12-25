// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	AgentStateDetector,
	TERMINAL_STATE_HOLD_MS,
	TerminalStateReader,
	parseTerminalState,
	parseTerminalStateReport,
	type AgentAdapter,
} from "../../../services/attention/detector";
import { parseCodexTerminalState } from "../../../services/attention/detector/hooks/codex";

// OSC 7501 bodies cut from corpus recordings, in order, with their times.
function recorded(name: string): [number, string][] {
	return (
		JSON.parse(
			readFileSync(
				join(
					__dirname,
					"../../fixtures/attention/terminal-state",
					`${name}.json`,
				),
				"utf8",
			),
		) as { reports: [number, string][] }
	).reports;
}

// The screen says nothing: these tests are about the reports alone.
const blindAdapter: AgentAdapter = {
	id: "blind",
	label: "Blind",
	binaries: [],
	titlePattern: null,
	settle: { working: 0, waiting: 250, done: 900, failed: 500 },
	readScreen: () => ({ state: "unknown", rule: "none", detail: null }),
};

/** Replay recorded reports; return each verdict change as [ms, state]. */
function replay(
	reports: [number, string][],
	endMs: number,
	detector = new AgentStateDetector(blindAdapter),
): [number, string][] {
	const reader = new TerminalStateReader();
	const changes: [number, string][] = [];
	let state = detector.current().state;
	const note = (at: number) => {
		const now = detector.current().state;
		if (now !== state) changes.push([at, now]);
		state = now;
	};
	const advance = (until: number) => {
		for (;;) {
			const deadline = detector.nextDeadline();
			if (deadline === null || deadline > until) return;
			detector.poll(deadline);
			note(deadline);
			if (detector.nextDeadline() === deadline) return;
		}
	};
	for (const [at, body] of reports) {
		advance(at);
		const signal = reader.push(body, at);
		if (signal) detector.pushSignal(signal);
		note(at);
	}
	advance(endMs);
	return changes;
}

describe("parseTerminalState", () => {
	it("maps the recorded state reports of Codex, Qwen Code, Crush and Copilot", () => {
		expect(parseTerminalState("state=working:app=codex", 5)).toEqual({
			source: "terminal",
			kind: "turn-start",
			at: 5,
			detail: null,
		});
		expect(
			parseTerminalState("state=blocked:app=codex:kind=permission", 5),
		).toMatchObject({ kind: "needs-input", detail: "permission" });
		// Qwen Code and Crush put the field order differently and add the
		// question itself, base64-encoded.
		expect(
			parseTerminalState(
				"state=blocked:kind=permission:app=qwen-code:msg=UGVybWlzc2lvbiBuZWVkZWQ6IFdyaXRlRmlsZQ==",
				5,
			),
		).toMatchObject({
			kind: "needs-input",
			detail: "Permission needed: WriteFile",
		});
		expect(parseTerminalState("state=done:app=copilot", 5)).toMatchObject({
			kind: "turn-end",
			detail: null,
		});
		expect(parseTerminalState("state=idle:app=crush", 5)).toMatchObject({
			kind: "turn-end",
			detail: "idle",
		});
		expect(parseTerminalState("state=error:app=codex", 5)).toMatchObject({
			kind: "error",
		});
	});

	it("returns null for what is not a state", () => {
		// Claude Code, Auggie and Droid send this query at start-up.
		expect(parseTerminalState("?", 1)).toBeNull();
		expect(parseTerminalState("state=clear", 1)).toBeNull();
		expect(parseTerminalState("state=dancing:app=x", 1)).toBeNull();
		expect(parseTerminalState("", 1)).toBeNull();
		expect(parseTerminalState("app=codex", 1)).toBeNull();
	});

	it("never lets a report smuggle control characters or junk into the detail", () => {
		const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
		expect(
			parseTerminalStateReport(
				`state=blocked:msg=${b64("Allow\u001b[2J\n  rm?\u0007")}`,
			)?.message,
		).toBe("Allow [2J rm?");
		expect(
			parseTerminalStateReport("state=blocked:msg=%%%not-base64")?.message,
		).toBeNull();
		// Not valid UTF-8.
		expect(parseTerminalStateReport("state=blocked:msg=/w==")?.message).toBe(
			null,
		);
		expect(
			parseTerminalStateReport(`state=blocked:msg=${b64("x".repeat(500))}`)
				?.message,
		).toHaveLength(200);
		expect(
			parseTerminalStateReport("state=blocked:kind=\u001b]0;x")?.kind,
		).toBeNull();
		expect(parseTerminalStateReport(`state=${"a".repeat(9000)}`)).toBeNull();
	});

	it("keeps the Codex wrapper to Codex's own reports", () => {
		expect(parseCodexTerminalState("state=done:app=codex", 2)?.kind).toBe(
			"turn-end",
		);
		expect(parseCodexTerminalState("state=done", 2)?.kind).toBe("turn-end");
		expect(parseCodexTerminalState("state=done:app=qwen-code", 2)).toBeNull();
	});
});

describe("TerminalStateReader + detector hold, on recorded sequences", () => {
	it("Codex 0.172 approval: drops the 9 ms working blip at start-up and reports blocked at once", () => {
		const reports = recorded("codex--0.172.0--approve-command-yes-s41-001");
		// idle 1697, working 1756, idle 1765, working 3562, blocked 5859,
		// working 10518, done 13969.
		// The blip is never reported; it only restarts the idle's hold.
		expect(replay(reports, 60_000)).toEqual([
			[1765 + TERMINAL_STATE_HOLD_MS.done, "done"],
			[3562 + TERMINAL_STATE_HOLD_MS.working, "working"],
			[5859, "waiting"],
			[10518 + TERMINAL_STATE_HOLD_MS.working, "working"],
			[13969 + TERMINAL_STATE_HOLD_MS.done, "done"],
		]);
	});

	it("Qwen Code: the 374 ms `done` before a tool call is never reported", () => {
		const reports = recorded("qwen--0.30.9--write-deny-1js");
		const changes = replay(reports, 40_000);
		expect(changes).toEqual([
			[2605 + TERMINAL_STATE_HOLD_MS.done, "done"],
			[7456 + TERMINAL_STATE_HOLD_MS.working, "working"],
			[12769, "waiting"],
			[26877 + TERMINAL_STATE_HOLD_MS.done, "done"],
		]);
	});

	it("carries the question of a blocked report as the verdict detail", () => {
		const detector = new AgentStateDetector(blindAdapter);
		replay(
			recorded("qwen--0.30.9--write-deny-1js").slice(0, 5),
			13_000,
			detector,
		);
		expect(detector.current()).toMatchObject({
			state: "waiting",
			source: "terminal",
			rule: "terminal.needs-input",
			detail: "Permission needed: WriteFile",
			since: 12769,
		});
	});

	it("Codex model error: `idle` after `error` does not clear the failure", () => {
		const reports = recorded("codex--0.172.0--model-error-s41-004");
		// idle 2187, working 3666, error 3950, idle 33486, working 34201, done 37621.
		expect(replay(reports, 48_000)).toEqual([
			[2187 + TERMINAL_STATE_HOLD_MS.done, "done"],
			[3666 + TERMINAL_STATE_HOLD_MS.working, "working"],
			[3950, "failed"],
			[34201 + TERMINAL_STATE_HOLD_MS.working, "working"],
			[37621 + TERMINAL_STATE_HOLD_MS.done, "done"],
		]);
	});

	it("Qwen Code sign-in: `clear` closes the blocked question", () => {
		const reports = recorded("qwen--0.29.10--first-run-auth-6yk");
		expect(reports.map(([, body]) => body.split(":")[0])).toEqual([
			"state=blocked",
			"state=clear",
		]);
		const [[blockedAt], [clearAt]] = reports;
		expect(replay(reports, 40_000)).toEqual([
			[blockedAt, "waiting"],
			[clearAt + TERMINAL_STATE_HOLD_MS.done, "done"],
		]);
		// A `clear` with nothing blocked says nothing.
		expect(new TerminalStateReader().push("state=clear", 1)).toBeNull();
	});

	it("a first `idle` is tentative: it introduces the agent but displaces nothing already seen", () => {
		// Codex 0.172 with a prompt typed during start-up: the screen already
		// reads working ("Waiting for startup") when Codex reports idle.
		const reports = recorded("codex--0.172.0--retry-then-ok-s41-012");
		const seen: AgentAdapter = {
			...blindAdapter,
			readScreen: () => ({ state: "working", rule: "x.busy", detail: null }),
		};
		const detector = new AgentStateDetector(seen);
		detector.pushFrame(
			{
				cols: 1,
				rows: 1,
				lines: [""],
				cursorRow: 0,
				cursorCol: 0,
				altScreen: false,
				title: null,
			},
			3700,
		);
		expect(detector.current().state).toBe("working");
		// idle 5705 (ignored), working 6307 (already working), done 12808.
		expect(replay(reports, 30_000, detector)).toEqual([
			[12808 + TERMINAL_STATE_HOLD_MS.done, "done"],
		]);
		// With nothing seen yet, the same first idle is believed.
		expect(replay(reports.slice(0, 1), 30_000)).toEqual([
			[5705 + TERMINAL_STATE_HOLD_MS.done, "done"],
		]);
	});

	it("forgets the sequence on reset", () => {
		const reader = new TerminalStateReader();
		expect(reader.push("state=error:app=codex", 1)?.kind).toBe("error");
		expect(reader.push("state=idle:app=codex", 2)).toBeNull();
		reader.reset();
		expect(reader.push("state=idle:app=codex", 3)).toMatchObject({
			kind: "turn-end",
			tentative: true,
		});
	});
});

describe("AgentStateDetector: terminal state hold", () => {
	const terminal = (
		kind: "turn-start" | "turn-end" | "needs-input" | "error",
		at: number,
	) => ({ source: "terminal" as const, kind, at, detail: null });

	it("reports a held state from the moment it was written, once the hold has passed", () => {
		const d = new AgentStateDetector(blindAdapter);
		expect(d.pushSignal(terminal("turn-start", 1000)).state).toBe("unknown");
		expect(d.nextDeadline()).toBe(1000 + TERMINAL_STATE_HOLD_MS.working);
		expect(d.poll(1000 + TERMINAL_STATE_HOLD_MS.working - 1).state).toBe(
			"unknown",
		);
		const v = d.poll(1000 + TERMINAL_STATE_HOLD_MS.working);
		expect(v).toMatchObject({
			state: "working",
			since: 1000,
			source: "terminal",
			rule: "terminal.turn-start",
		});
		expect(d.nextDeadline()).toBeNull();
	});

	it("a repeat of the held state does not restart its hold", () => {
		const d = new AgentStateDetector(blindAdapter);
		d.pushSignal(terminal("turn-end", 1000));
		d.pushSignal(terminal("turn-end", 1300));
		expect(d.poll(1000 + TERMINAL_STATE_HOLD_MS.done).state).toBe("done");
	});

	it("blocked and error are believed at once and cancel a held state", () => {
		const d = new AgentStateDetector(blindAdapter);
		d.pushSignal(terminal("turn-start", 1000));
		expect(d.pushSignal(terminal("needs-input", 1050)).state).toBe("waiting");
		expect(d.nextDeadline()).toBeNull();
		expect(d.poll(5000).state).toBe("waiting");
		expect(d.pushSignal(terminal("error", 6000)).state).toBe("failed");
	});

	it("hook signals are not held", () => {
		const d = new AgentStateDetector(blindAdapter);
		expect(
			d.pushSignal({ source: "hook", kind: "turn-end", at: 10, detail: null })
				.state,
		).toBe("done");
	});

	it("takes the earlier of the screen's and the report's deadline", () => {
		const idle: AgentAdapter = {
			...blindAdapter,
			readScreen: () => ({ state: "done", rule: "x.idle", detail: null }),
		};
		const d = new AgentStateDetector(idle);
		const frame = {
			cols: 1,
			rows: 1,
			lines: [""],
			cursorRow: 0,
			cursorCol: 0,
			altScreen: false,
			title: null,
		};
		d.pushFrame(frame, 1000); // settles at 1900
		d.pushSignal(terminal("turn-start", 1100)); // held until 1250
		expect(d.nextDeadline()).toBe(1250);
		expect(d.poll(1250).state).toBe("working");
		expect(d.nextDeadline()).toBe(1900);
		// The screen's done began at 1000, before the report: working stands.
		expect(d.poll(1900).state).toBe("working");
	});
});
