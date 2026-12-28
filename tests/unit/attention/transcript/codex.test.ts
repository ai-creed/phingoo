import { describe, expect, it } from "vitest";
import { parseCodexRollout } from "../../../../services/attention/transcript/codex";
import { selectReply } from "../../../../services/attention/transcript/select-reply";
import type { TranscriptRecord } from "../../../../services/attention/transcript/types";
import {
	CODEX_ID,
	codexEvent,
	codexMeta,
	codexTurn,
	fixture,
	jsonl,
	ms,
} from "./lines";

function parse(text: string): TranscriptRecord[] {
	const parsed = parseCodexRollout(text, CODEX_ID);
	if (!parsed.ok) throw new Error(parsed.reason);
	return parsed.records;
}

const report = (s: number, status: string) =>
	codexEvent(s, "item_completed", {
		turn_id: "t1",
		started_at_ms: ms(s) - 500,
		item: {
			type: "McpToolCall",
			id: "call-1",
			server: "phingoo",
			tool: "report_session_status",
			arguments: { state: "waiting" },
			status,
		},
	});

describe("parseCodexRollout", () => {
	it("reads the turns, replies and self-reports of a session", () => {
		const records = parse(fixture("codex"));

		expect(records.filter((r) => r.kind === "turn-start")).toEqual([
			{
				kind: "turn-start",
				turnId: "turn-1",
				at: ms(1),
				text: "Add a greeting.",
			},
			{
				kind: "turn-start",
				turnId: "turn-2",
				at: ms(60),
				text: "Now remove it.",
			},
		]);
		expect(records.filter((r) => r.kind === "self-report")).toEqual([
			{
				kind: "self-report",
				turnId: "turn-1",
				callId: "call-status-1",
				at: ms(3) - 500,
				state: "active",
			},
		]);
		expect(records.filter((r) => r.kind === "turn-end")).toEqual([
			{
				kind: "turn-end",
				turnId: "turn-1",
				at: ms(6),
				outcome: "completed",
				text: "Added it.",
			},
			{
				kind: "turn-end",
				turnId: "turn-2",
				at: ms(63),
				outcome: "completed",
				text: "Removed it. Should I commit?",
			},
		]);
	});

	it("a Codex sub-turn is never a start or an end", () => {
		const sub = { root_turn_id: "root" };
		const records = parse(
			jsonl(
				codexMeta(),
				codexTurn(1, "task_started", "t1", sub),
				codexTurn(2, "task_complete", "t1", {
					...sub,
					last_agent_message: "Found it.",
				}),
				codexTurn(3, "turn_aborted", "t1", sub),
			),
		);

		expect(records.map((r) => r.kind)).toEqual([
			"activity",
			"activity",
			"activity",
		]);
	});

	it("leaves out the turns a subagent inherits from its parent", () => {
		const numbered = (ordinal: number, line: object) => ({ ...line, ordinal });
		const records = parse(
			jsonl(
				codexMeta(CODEX_ID, {
					forked_from_id: "parent",
					subagent_history_start_ordinal: 4,
				}),
				numbered(1, codexMeta("parent")),
				numbered(2, codexTurn(1, "task_started", "p1")),
				numbered(
					3,
					codexTurn(2, "task_complete", "p1", { last_agent_message: "Old." }),
				),
				numbered(4, codexTurn(3, "task_started", "t1", { root_turn_id: "p1" })),
			),
		);

		expect(records.map((r) => r.kind)).toEqual(["activity"]);
	});

	it("leaves out turns a fork copied without saying where its own begin", () => {
		// Copied lines carry the fork's time; the payload keeps the original's.
		const at = (s: number) => ms(s) / 1000;
		const records = parse(
			jsonl(
				codexMeta(CODEX_ID, { forked_from_id: "parent" }),
				codexTurn(100, "task_started", "p1", { started_at: at(1) }),
				codexTurn(100, "task_complete", "p1", {
					completed_at: at(2),
					last_agent_message: "Old.",
				}),
				codexTurn(100, "turn_aborted", "p2", { completed_at: at(96) }),
				codexTurn(101, "task_started", "t1", {
					started_at: Math.floor(at(101)),
				}),
				codexTurn(103, "task_complete", "t1", {
					completed_at: at(101),
					last_agent_message: "New.",
				}),
			),
		);

		expect(records.map((r) => [r.kind, r.turnId])).toEqual([
			["turn-start", "t1"],
			["turn-end", "t1"],
		]);
	});

	it("a failed status call is not a self-report", () => {
		const records = parse(jsonl(codexMeta(), report(2, "failed")));

		expect(records.map((r) => r.kind)).toEqual(["activity"]);
	});

	it("a record without a timestamp is neither a start nor an end", () => {
		const records = parse(
			jsonl(codexMeta(), {
				...codexTurn(1, "task_started", "t1"),
				timestamp: undefined,
			}),
		);

		expect(records.map((r) => r.kind)).toEqual(["activity"]);
	});

	it("a partial last line is not a completion", () => {
		const whole = jsonl(
			codexMeta(),
			codexTurn(1, "task_started", "t1"),
			codexTurn(2, "task_complete", "t1", { last_agent_message: "Done." }),
		);
		const records = parse(whole.slice(0, -1));

		expect(
			selectReply(records, {
				generation: 1,
				turn: 1,
				notBefore: ms(0),
				endedAt: ms(9),
			}),
		).toMatchObject({ kind: "pending" });
	});

	it("rejects a transcript whose records carry another id", () => {
		expect(parseCodexRollout(fixture("codex"), "other")).toEqual({
			ok: false,
			reason: "identity-mismatch",
		});
		expect(
			parseCodexRollout(jsonl(codexMeta(), codexMeta("stranger")), CODEX_ID),
		).toEqual({ ok: false, reason: "identity-mismatch" });
	});

	it("accepts the history a fork copies from its parents", () => {
		const text = jsonl(
			codexMeta(CODEX_ID, { forked_from_id: "parent" }),
			codexMeta("parent", { forked_from_id: "grandparent" }),
			codexMeta("grandparent"),
		);

		expect(parseCodexRollout(text, CODEX_ID)).toEqual({
			ok: true,
			records: [],
		});
		expect(parseCodexRollout(text, "parent")).toMatchObject({ ok: false });
	});
});
