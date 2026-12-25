// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseClaudeTranscriptLine } from "../../../../services/attention/transcript/claude";

// Real lines: a `claude -p` session of Claude Code 2.1.358 (read one file,
// answer "done"), noise lines included, large attachment lines dropped.
const FIXTURE = join(
	__dirname,
	"../../../fixtures/attention/transcript/claude-2.1.358-print-session.jsonl",
);

const lineOf = (o: Record<string, unknown>) =>
	JSON.stringify({
		timestamp: "2026-12-25T10:00:00.000Z",
		sessionId: "s",
		cwd: "/r",
		isSidechain: false,
		...o,
	});

describe("parseClaudeTranscriptLine", () => {
	it("reads a real session: prompt, tool call, tool result, final answer", () => {
		const lines = readFileSync(FIXTURE, "utf8").split("\n").filter(Boolean);
		const entries = lines
			.map(parseClaudeTranscriptLine)
			.filter((e) => e !== null);
		expect(lines.length).toBeGreaterThan(entries.length); // noise was skipped
		expect(entries.map((e) => e.signal?.kind)).toEqual([
			"turn-start",
			"tool-start",
			"tool-end",
			"turn-end",
		]);
		expect(entries[1].signal?.detail).toBe("Read");
		expect(entries[3].signal).toMatchObject({
			source: "transcript",
			detail: "done",
		});
		for (const e of entries) {
			expect(e.sessionId).toBe("5fcdec67-1710-41ce-8a14-ab7b3b98e7e7");
			expect(e.cwd).toMatch(/t2\/proj$/);
		}
		const at = entries.map((e) => e.signal?.at ?? 0);
		expect([...at].sort((a, b) => a - b)).toEqual(at);
		expect(at[0]).toBe(Date.parse("2026-12-25T15:57:54.245Z"));
	});

	it("a question tool is the question; any other tool call is just work", () => {
		const ask = parseClaudeTranscriptLine(
			lineOf({
				type: "assistant",
				message: {
					role: "assistant",
					stop_reason: "tool_use",
					content: [{ type: "tool_use", name: "AskUserQuestion", input: {} }],
				},
			}),
		);
		expect(ask?.signal?.kind).toBe("needs-input");
		// KNOWN LIMIT: a Bash call waiting on a permission prompt is written
		// exactly like one that is running.
		const bash = parseClaudeTranscriptLine(
			lineOf({
				type: "assistant",
				message: {
					role: "assistant",
					stop_reason: "tool_use",
					content: [{ type: "tool_use", name: "Bash", input: {} }],
				},
			}),
		);
		expect(bash?.signal?.kind).toBe("tool-start");
	});

	it("ignores sub-agent traffic, meta messages, thinking blocks and noise", () => {
		const user = { type: "user", message: { role: "user", content: "hi" } };
		expect(
			parseClaudeTranscriptLine(lineOf({ ...user, isSidechain: true })),
		).toBeNull();
		expect(
			parseClaudeTranscriptLine(lineOf({ ...user, isMeta: true })),
		).toBeNull();
		expect(
			parseClaudeTranscriptLine(
				lineOf({
					type: "assistant",
					message: {
						role: "assistant",
						stop_reason: "tool_use",
						content: [{ type: "thinking", thinking: "…" }],
					},
				}),
			),
		).toBeNull();
		expect(
			parseClaudeTranscriptLine('{"type":"last-prompt","sessionId":"s"}'),
		).toBeNull();
		expect(parseClaudeTranscriptLine('{"type":"user" broken')).toBeNull();
		expect(parseClaudeTranscriptLine(JSON.stringify(user))).toBeNull(); // no timestamp
	});

	it("an interrupt ends the turn; an API error message is a failure", () => {
		expect(
			parseClaudeTranscriptLine(
				lineOf({
					type: "user",
					message: {
						role: "user",
						content: [
							{
								type: "text",
								text: "[Request interrupted by user for tool use]",
							},
						],
					},
				}),
			)?.signal?.kind,
		).toBe("turn-end");
		expect(
			parseClaudeTranscriptLine(
				lineOf({
					type: "assistant",
					isApiErrorMessage: true,
					message: {
						role: "assistant",
						stop_reason: "stop_sequence",
						content: [{ type: "text", text: "API Error: 529 Overloaded" }],
					},
				}),
			)?.signal,
		).toMatchObject({ kind: "error", detail: "API Error: 529 Overloaded" });
	});
});
