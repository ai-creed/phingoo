// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseCodexRolloutLine } from "../../../../services/attention/transcript/codex";

// Real lines: a rollout written by codex-cli 0.180.0 driven by the benchmark's
// scripted model (real binary, stand-in model API). session_meta is trimmed
// of its multi-KB instructions; world_state / token_usage lines are dropped.
const FIXTURE = join(
	__dirname,
	"../../../fixtures/attention/transcript/codex-0.180.0-scripted-session.jsonl",
);

const ev = (payload: Record<string, unknown>, type = "event_msg") =>
	JSON.stringify({ timestamp: "2026-12-25T10:00:00.000Z", type, payload });

describe("parseCodexRolloutLine", () => {
	it("reads a real rollout: start, user turn, command, output, completion", () => {
		const entries = readFileSync(FIXTURE, "utf8")
			.split("\n")
			.filter(Boolean)
			.map(parseCodexRolloutLine)
			.filter((e) => e !== null);
		expect(entries[0]).toMatchObject({
			signal: { kind: "session-start", source: "transcript" },
			sessionId: "01a2adea-f97e-79a3-8c96-45a1974c407f",
		});
		expect(entries[0].cwd).toMatch(/t1\/repo$/);
		const kinds = entries.map((e) => e.signal?.kind ?? "(cwd)");
		expect(kinds).toEqual([
			"session-start",
			"turn-start",
			"(cwd)",
			"tool-start",
			"tool-end",
			"turn-end",
		]);
		expect(entries[3].signal?.detail).toBe("exec_command");
		expect(entries[5].signal?.detail).toBe("All done here.");
	});

	it("turn outcomes (field names from codex-rs/protocol)", () => {
		expect(
			parseCodexRolloutLine(ev({ type: "turn_started", turn_id: "t" }))?.signal
				?.kind,
		).toBe("turn-start");
		expect(
			parseCodexRolloutLine(ev({ type: "turn_aborted", reason: "interrupted" }))
				?.signal,
		).toMatchObject({ kind: "turn-end", detail: "interrupted" });
		expect(
			parseCodexRolloutLine(
				ev({
					type: "task_complete",
					last_agent_message: null,
					error: { message: "stream disconnected" },
				}),
			)?.signal,
		).toMatchObject({ kind: "error", detail: "stream disconnected" });
	});

	it("ignores token accounting and unknown lines", () => {
		expect(
			parseCodexRolloutLine(ev({ type: "token_count", info: {} })),
		).toBeNull();
		expect(
			parseCodexRolloutLine(
				ev({ type: "message", role: "assistant" }, "response_item"),
			),
		).toBeNull();
		expect(
			parseCodexRolloutLine('{"type":"world_state","payload":{}}'),
		).toBeNull();
		expect(parseCodexRolloutLine("{broken")).toBeNull();
	});
});
