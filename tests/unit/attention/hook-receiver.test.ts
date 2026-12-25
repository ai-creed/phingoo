// @vitest-environment node
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
	AttentionSignalResult,
	AttentionSignalSink,
	AttentionSignalTarget,
} from "../../../services/attention/attention-detector-service";
import type { AgentSignal } from "../../../services/attention/detector/types";
import {
	HookReceiver,
	type ReceivedHookEvent,
} from "../../../services/attention/hook-receiver";

type Push = {
	target: AttentionSignalTarget;
	signal: AgentSignal;
	adapterId?: string;
};

function fakeSink(known: string[]): AttentionSignalSink & { pushes: Push[] } {
	const pushes: Push[] = [];
	return {
		pushes,
		pushSignal(target, signal, options): AttentionSignalResult {
			pushes.push({ target, signal, adapterId: options?.adapterId });
			if ("terminalSessionId" in target) {
				return known.includes(target.terminalSessionId)
					? { delivered: true, to: "session", key: target.terminalSessionId }
					: { delivered: false, reason: "unknown-session" };
			}
			return { delivered: true, to: "external", key: `cwd:${target.cwd}` };
		},
	};
}

describe("HookReceiver", () => {
	let dir: string;
	let clock: number;
	let got: ReceivedHookEvent[];
	const write = (o: Record<string, unknown>) =>
		appendFileSync(
			join(dir, `${String(o.cli)}.jsonl`),
			`${JSON.stringify(o)}\n`,
		);
	const receiver = (sink?: AttentionSignalSink) =>
		new HookReceiver({
			dir,
			sink,
			watch: false,
			pollMs: 0,
			from: "start",
			now: () => clock,
			onEvent: (r) => got.push(r),
		});

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "phingoo-recv-"));
		clock = 1_800_000_000_400;
		got = [];
	});
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	it("routes to the Phingoo terminal when the hook ran inside one", () => {
		const sink = fakeSink(["term-1"]);
		const r = receiver(sink);
		write({
			ts: 1_800_000_000,
			cli: "claude",
			event: "PermissionRequest",
			tsid: "term-1",
			payload: { session_id: "s", cwd: "/repo", tool_name: "Bash" },
		});
		r.readOnce();
		expect(sink.pushes).toHaveLength(1);
		expect(sink.pushes[0]).toMatchObject({
			target: { terminalSessionId: "term-1" },
			adapterId: "claude",
			signal: { kind: "needs-input", source: "hook" },
		});
		expect(got[0].result).toEqual({
			delivered: true,
			to: "session",
			key: "term-1",
		});
	});

	it("falls back to the working directory (external session) otherwise", () => {
		const sink = fakeSink([]);
		const r = receiver(sink);
		write({
			ts: 1_800_000_000,
			cli: "codex",
			event: "notify",
			tsid: "",
			payload: { type: "agent-turn-complete", "thread-id": "t", cwd: "/else" },
		});
		write({
			ts: 1_800_000_000,
			cli: "claude",
			event: "Stop",
			tsid: "closed-term",
			payload: { session_id: "s", cwd: "/repo" },
		});
		r.readOnce();
		expect(sink.pushes.map((p) => p.target)).toEqual([
			// spool files are read in name order: claude.jsonl, then codex.jsonl
			{ terminalSessionId: "closed-term" },
			{ cwd: "/repo" },
			{ cwd: "/else" },
		]);
		expect(got.map((g) => g.result?.delivered && g.result.to)).toEqual([
			"external",
			"external",
		]);
	});

	it("uses the envelope's event name when the payload has none", () => {
		const r = receiver();
		write({
			ts: 1_800_000_000,
			cli: "claude",
			event: "Stop",
			tsid: "",
			payload: { session_id: "s", cwd: "/r" },
		});
		r.readOnce();
		expect(got[0].signal?.kind).toBe("turn-end");
	});

	it("reports events that carry no state, without routing them", () => {
		const sink = fakeSink([]);
		const r = receiver(sink);
		write({
			ts: 1_800_000_000,
			cli: "claude",
			event: "SubagentStop",
			tsid: "",
			payload: { session_id: "s", cwd: "/r" },
		});
		r.readOnce();
		expect(got).toHaveLength(1);
		expect(got[0].signal).toBeNull();
		expect(sink.pushes).toHaveLength(0);
	});

	it("timestamps live events with its own clock, backlog with the hook's, never backwards", () => {
		const r = receiver();
		// backlog from an hour ago, then two live events in the same second
		write({
			ts: 1_799_996_400,
			cli: "claude",
			event: "UserPromptSubmit",
			tsid: "",
			payload: { session_id: "s", cwd: "/r" },
		});
		write({
			ts: 1_800_000_000,
			cli: "claude",
			event: "PreToolUse",
			tsid: "",
			payload: { session_id: "s", cwd: "/r" },
		});
		r.readOnce();
		clock += 300;
		write({
			ts: 1_800_000_000,
			cli: "claude",
			event: "PermissionRequest",
			tsid: "",
			payload: { session_id: "s", cwd: "/r" },
		});
		r.readOnce();
		const at = got.map((g) => g.signal?.at);
		expect(at[0]).toBe(1_799_996_400_000);
		expect(at[1]).toBe(1_800_000_000_400);
		expect(at[2]).toBe(1_800_000_000_700);
	});
});
