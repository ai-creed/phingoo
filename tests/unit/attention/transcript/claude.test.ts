import { describe, expect, it } from "vitest";
import { parseClaudeTranscript } from "../../../../services/attention/transcript/claude";
import { selectReply } from "../../../../services/attention/transcript/select-reply";
import type { TranscriptRecord } from "../../../../services/attention/transcript/types";
import {
	CLAUDE_ID,
	claudeReply,
	claudeUser,
	fixture,
	jsonl,
	ms,
} from "./lines";

function parse(text: string): TranscriptRecord[] {
	const parsed = parseClaudeTranscript(text, CLAUDE_ID);
	if (!parsed.ok) throw new Error(parsed.reason);
	return parsed.records;
}

const select = (records: TranscriptRecord[], from = 0, to = 100) =>
	selectReply(records, {
		generation: 1,
		turn: 1,
		notBefore: ms(from),
		endedAt: ms(to),
	});

const ends = (records: TranscriptRecord[]) =>
	records.filter((r) => r.kind === "turn-end");

describe("parseClaudeTranscript", () => {
	it("reads the turns, replies and self-reports of a session", () => {
		const records = parse(fixture("claude"));

		expect(records.filter((r) => r.kind === "turn-start")).toEqual([
			{
				kind: "turn-start",
				turnId: "u1",
				at: ms(0),
				text: "Add a greeting to the readme.",
			},
			{
				kind: "turn-start",
				turnId: "u2",
				at: ms(60),
				text: "Now remove it again.",
			},
		]);
		expect(records.filter((r) => r.kind === "self-report")).toEqual([
			{
				kind: "self-report",
				turnId: "u1",
				callId: "toolu_status1",
				at: ms(3),
				state: "active",
			},
		]);
		expect(ends(records)).toEqual([
			{
				kind: "turn-end",
				turnId: "u1",
				at: ms(7),
				outcome: "completed",
				text: "Added the greeting.",
			},
			{
				kind: "turn-end",
				turnId: "u2",
				at: ms(63),
				outcome: "completed",
				text: "Removed it.\n\nShould I commit the change?",
			},
		]);
	});

	it("keeps the full reply", () => {
		const text = `${"a".repeat(20_000)}\nWhich one?`;
		const records = parse(
			jsonl(
				claudeUser("u1", null, 1),
				claudeReply("a1", "u1", 2, "end_turn", { type: "text", text }),
			),
		);

		expect(select(records)).toEqual({
			kind: "completed",
			text,
			startedAt: ms(1),
			completedAt: ms(2),
		});
	});

	it("joins the text lines of one Claude message", () => {
		const message = (uuid: string, parent: string, block: object) => ({
			...claudeReply(uuid, parent, 2, "end_turn"),
			message: {
				id: "msg-one",
				content: [block],
				stop_reason: "end_turn",
			},
		});
		const thought = message("a1", "u1", { type: "thinking", thinking: "" });
		const start = claudeUser("u1", null, 1);

		expect(select(parse(jsonl(start, thought)))).toEqual({
			kind: "pending",
			reason: "empty",
		});
		const records = parse(
			jsonl(
				start,
				thought,
				message("a2", "a1", { type: "text", text: "First." }),
				message("a3", "a2", { type: "text", text: "Second?" }),
			),
		);
		expect(ends(records)).toHaveLength(1);
		expect(select(records)).toMatchObject({
			kind: "completed",
			text: "First.\nSecond?",
		});
	});

	it("ignores a partial last line", () => {
		const whole = jsonl(
			claudeUser("u1", null, 1),
			claudeReply("a1", "u1", 2, "end_turn"),
		);

		expect(select(parse(whole.slice(0, -1)))).toMatchObject({
			kind: "pending",
		});
		expect(select(parse(whole.slice(0, -20)))).toMatchObject({
			kind: "pending",
		});
	});

	it("skips a malformed line without losing the rest", () => {
		const records = parse(
			`${jsonl(claudeUser("u1", null, 1))}{"type":"assist\n\nnull\n${jsonl(
				claudeReply("a1", "u1", 2, "end_turn"),
			)}`,
		);

		expect(select(records)).toMatchObject({ kind: "completed" });
	});

	it("ignores subagent replies", () => {
		const records = parse(
			jsonl(
				claudeUser("u1", null, 1),
				claudeUser("s1", null, 2, "Search.", { isSidechain: true }),
				claudeReply("s2", "s1", 3, "end_turn", undefined, {
					isSidechain: true,
				}),
			),
		);

		expect(records.map((r) => r.kind)).toEqual(["turn-start"]);
		expect(select(records)).toMatchObject({ kind: "pending" });
	});

	it("ignores tool output as a prompt or reply", () => {
		const records = parse(
			jsonl(
				claudeUser("u1", null, 1),
				claudeReply("a1", "u1", 2, "tool_use", {
					type: "tool_use",
					id: "t1",
					name: "Bash",
					input: {},
				}),
				claudeUser("r1", "a1", 3, [
					{ type: "tool_result", tool_use_id: "t1", content: "ok" },
				]),
			),
		);

		expect(records.map((r) => r.kind)).toEqual([
			"turn-start",
			"activity",
			"activity",
		]);
	});

	it.each([
		["<local-command-stdout>ok</local-command-stdout>", []],
		["<local-command-stderr>no</local-command-stderr>", []],
		["<bash-stdout>ok</bash-stdout><bash-stderr></bash-stderr>", ["activity"]],
		["<bash-stderr>no</bash-stderr>", ["activity"]],
	])("command output is not a prompt: %s", (content, kinds) => {
		const records = parse(jsonl(claudeUser("u1", null, 1, content)));

		expect(records.map((r) => r.kind)).toEqual(kinds);
	});

	it.each(["isMeta", "isCompactSummary"])(
		"an injected %s record is not a prompt",
		(flag) => {
			const records = parse(
				jsonl(claudeUser("u1", null, 1, "Injected.", { [flag]: true })),
			);

			expect(records.map((r) => r.kind)).toEqual(["activity"]);
		},
	);

	it("ties a Claude reply to its prompt through parentUuid", () => {
		const old = claudeUser("u1", null, 1);
		const current = claudeUser("u2", "u1", 10);

		const stale = parse(
			jsonl(old, current, claudeReply("a1", "u1", 11, "end_turn")),
		);
		expect(select(stale, 5)).toMatchObject({ kind: "pending" });

		const broken = parse(
			jsonl(current, claudeReply("a1", "lost", 11, "end_turn")),
		);
		expect(ends(broken)[0]).toMatchObject({ turnId: null });
		expect(select(broken)).toEqual({
			kind: "unusable",
			reason: "ambiguous-turn",
		});
	});

	it("follows logicalParentUuid across a compaction", () => {
		const records = parse(
			jsonl(
				claudeUser("u1", null, 1),
				{
					uuid: "b1",
					parentUuid: null,
					logicalParentUuid: "u1",
					type: "system",
					subtype: "compact_boundary",
					sessionId: CLAUDE_ID,
				},
				claudeUser("c1", "b1", 2, "Summary.", { isCompactSummary: true }),
				claudeReply("a1", "c1", 3, "end_turn"),
			),
		);

		expect(ends(records)[0]).toMatchObject({ turnId: "u1" });
	});

	const boundary = (metadata: object) => ({
		uuid: "b1",
		parentUuid: null,
		logicalParentUuid: "lost",
		type: "system",
		subtype: "compact_boundary",
		sessionId: CLAUDE_ID,
		compactMetadata: metadata,
	});

	it.each([
		["the preserved tail", { preservedSegment: { tailUuid: "u1" } }, "u1"],
		["nothing", {}, null],
	])(
		"ties a turn across a compaction with a lost parent to %s",
		(_, metadata, turnId) => {
			const records = parse(
				jsonl(
					claudeUser("u1", null, 1),
					boundary(metadata),
					claudeReply("a1", "b1", 3, "end_turn"),
				),
			);

			expect(ends(records)[0]).toMatchObject({ turnId });
		},
	);

	const command = (name: string) =>
		`<command-name>${name}</command-name>\n<command-message>x</command-message>`;

	it.each([
		[
			"a user record",
			claudeUser(
				"o1",
				"c1",
				12,
				"<local-command-stdout>ok</local-command-stdout>",
			),
		],
		[
			"a system record",
			{
				uuid: "o1",
				parentUuid: "c1",
				type: "system",
				subtype: "local_command",
				content: "<local-command-stdout></local-command-stdout>",
				sessionId: CLAUDE_ID,
			},
		],
	])("a local command answered by %s does not hide the reply", (_, output) => {
		const records = parse(
			jsonl(
				claudeUser("u1", null, 1),
				claudeReply("a1", "u1", 2, "end_turn"),
				claudeUser(
					"m1",
					"a1",
					10,
					"<local-command-caveat>x</local-command-caveat>",
					{ isMeta: true },
				),
				claudeUser("c1", "m1", 11, command("/model")),
				output,
			),
		);

		expect(records.map((r) => r.kind)).toEqual(["turn-start", "turn-end"]);
		expect(select(records)).toMatchObject({ kind: "completed" });
	});

	it("a slash command that starts agent work is a turn start", () => {
		const records = parse(
			jsonl(
				claudeUser("c1", null, 1, command("/doctor")),
				claudeUser("m1", "c1", 1, [{ type: "text", text: "Check." }], {
					isMeta: true,
				}),
				claudeReply("a1", "m1", 3, "end_turn"),
			),
		);

		expect(records[0]).toMatchObject({ kind: "turn-start", turnId: "c1" });
		expect(select(records)).toMatchObject({ kind: "completed" });
	});

	it("a record without a timestamp is neither a start nor an end", () => {
		const records = parse(
			jsonl(
				claudeUser("u1", null, 1, "Go.", { timestamp: undefined }),
				claudeReply("a1", "u1", 2, "end_turn", undefined, {
					timestamp: "soon",
				}),
			),
		);

		expect(records.map((r) => r.kind)).toEqual(["activity", "activity"]);
	});

	it("rejects a transcript whose records carry another id", () => {
		const text = jsonl(
			claudeUser("u1", null, 1),
			claudeUser("u2", "u1", 2, "Again.", { sessionId: "other" }),
		);

		expect(parseClaudeTranscript(text, CLAUDE_ID)).toEqual({
			ok: false,
			reason: "identity-mismatch",
		});
		expect(parseClaudeTranscript(fixture("claude"), "other")).toEqual({
			ok: false,
			reason: "identity-mismatch",
		});
	});
});
