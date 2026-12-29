import { describe, expect, it } from "vitest";
import { parseClaudeTranscript } from "../../../../services/attention/transcript/claude";
import { parseCodexRollout } from "../../../../services/attention/transcript/codex";
import { selectReply } from "../../../../services/attention/transcript/select-reply";
import type {
	ParsedTranscript,
	TranscriptRecord,
} from "../../../../services/attention/transcript/types";
import {
	CLAUDE_ID,
	CODEX_ID,
	claudeReply,
	claudeUser,
	codexMeta,
	codexTurn,
	jsonl,
	ms,
} from "./lines";

const start = (turnId: string | null, at: number): TranscriptRecord => ({
	kind: "turn-start",
	turnId,
	at,
	text: "",
});
const end = (
	turnId: string | null,
	at: number,
	text = turnId ?? "",
): TranscriptRecord => ({
	kind: "turn-end",
	turnId,
	at,
	outcome: "completed",
	text,
});
const startA = start("a", 100);
const endA = end("a", 200, "A");
const startB = start("b", 300);
const endB = end("b", 400, "B");

const select = (records: TranscriptRecord[], notBefore = 0, endedAt = 1_000) =>
	selectReply(records, { generation: 1, turn: 1, notBefore, endedAt });

function selectParsed(parsed: ParsedTranscript) {
	if (!parsed.ok) throw new Error(parsed.reason);
	return select(parsed.records, 0, Number.MAX_SAFE_INTEGER);
}

const claude = (...lines: object[]) =>
	selectParsed(
		parseClaudeTranscript(
			jsonl(claudeUser("u1", null, 1), ...lines),
			CLAUDE_ID,
		),
	);
const codex = (...lines: object[]) =>
	selectParsed(
		parseCodexRollout(
			jsonl(codexMeta(), codexTurn(1, "task_started", "t1"), ...lines),
			CODEX_ID,
		),
	);

describe("selectReply", () => {
	it("selects only the current turn's reply", () => {
		expect(select([startA, endA, startB, endB], 250)).toEqual({
			kind: "completed",
			text: "B",
			startedAt: 300,
			completedAt: 400,
		});
	});

	it("requires a start marker inside the turn", () => {
		const noStart = { kind: "pending", reason: "no-start" };
		expect(select([startA, endA], 101)).toEqual(noStart);
		expect(select([startA, endA], 0, 99)).toEqual(noStart);
		expect(select([])).toEqual(noStart);
		expect(select([startA, endA], 100, 100)).toMatchObject({
			kind: "completed",
		});
	});

	it("a queued prompt hides the earlier reply", () => {
		expect(select([startA, endA, startB])).toEqual({
			kind: "pending",
			reason: "no-end",
		});
	});

	it("a late end of an older turn is not the current reply", () => {
		expect(select([startA, startB, endA])).toMatchObject({ kind: "pending" });
		expect(select([startA, startB, endA, endB])).toMatchObject({
			kind: "completed",
			text: "B",
		});
		expect(select([startA, startB, endB, endA])).toMatchObject({
			kind: "completed",
			text: "B",
		});
	});

	it("an end of a turn that never started is not a late one", () => {
		expect(select([startB, endB, end("c", 500)])).toEqual({
			kind: "pending",
			reason: "active",
		});
	});

	it.each([
		["a start without an id", [start(null, 300), endB]],
		["a start without an id and no end", [start(null, 300)]],
		["an end without an id", [startB, end(null, 400)]],
		["an end without an id after the reply", [startB, endB, end(null, 500)]],
		["two ends for one turn", [startB, endB, end("b", 500)]],
	])("abstains when a start and an end cannot be paired: %s", (_, records) => {
		expect(select(records)).toEqual({
			kind: "unusable",
			reason: "ambiguous-turn",
		});
	});

	it("activity after the end is not a completion", () => {
		expect(
			select([startA, endA, { kind: "activity", turnId: "a", at: 300 }]),
		).toEqual({ kind: "pending", reason: "active" });
	});

	it("self-reports are ignored", () => {
		expect(
			select([
				startA,
				endA,
				{
					kind: "self-report",
					turnId: "a",
					callId: "c",
					at: 300,
					state: "waiting",
				},
			]),
		).toMatchObject({ kind: "completed" });
	});

	it.each([
		[
			"max_tokens",
			"truncated",
			() => claude(claudeReply("a1", "u1", 2, "max_tokens")),
		],
		["refusal", "refused", () => claude(claudeReply("a1", "u1", 2, "refusal"))],
		[
			"interrupted",
			"interrupted",
			() =>
				claude(
					claudeUser("i1", "u1", 2, [
						{ type: "text", text: "[Request interrupted by user]" },
					]),
				),
		],
		[
			"turn_aborted",
			"interrupted",
			() =>
				codex(codexTurn(2, "turn_aborted", "t1", { reason: "interrupted" })),
		],
	])("incomplete endings are unusable: %s", (_, reason, run) => {
		expect(run()).toEqual({ kind: "unusable", reason });
	});

	it.each([
		[
			"claude",
			() =>
				claude(
					claudeReply("a1", "u1", 2, "end_turn", { type: "text", text: " " }),
				),
		],
		[
			"codex",
			() =>
				codex(
					codexTurn(2, "task_complete", "t1", { last_agent_message: null }),
				),
		],
	])("an empty completion may still be written: %s", (_, run) => {
		expect(run()).toEqual({ kind: "pending", reason: "empty" });
	});

	it.each([
		[
			"claude",
			() =>
				claude(
					claudeReply("a1", "u1", 2, "stop_sequence", undefined, {
						isApiErrorMessage: true,
					}),
				),
		],
		[
			"codex",
			() =>
				codex(
					codexTurn(2, "task_complete", "t1", {
						last_agent_message: null,
						error: { message: "boom" },
					}),
				),
		],
	])("an API error is failure: %s", (_, run) => {
		expect(run()).toEqual({ kind: "failed", startedAt: ms(1) });
	});
});
