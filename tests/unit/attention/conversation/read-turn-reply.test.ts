import {
	appendFileSync,
	mkdirSync,
	mkdtempSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	findStatusCall,
	readTurnReply,
} from "../../../../services/attention/conversation/read-turn-reply";
import type { ConversationRef } from "../../../../services/attention/conversation/resume-form";
import {
	CLAUDE_ID,
	CODEX_ID,
	claudeReply,
	claudeUser,
	codexEvent,
	codexMeta,
	codexTurn,
	jsonl,
	ms,
} from "../transcript/lines";

const OTHER_ID = "33333333-3333-4333-8333-333333333333";
const CLAUDE: ConversationRef = {
	provider: "claude",
	conversationId: CLAUDE_ID,
};
const CODEX: ConversationRef = { provider: "codex", conversationId: CODEX_ID };
const MIB = 1024 * 1024;

const makeHome = () => mkdtempSync(join(tmpdir(), "rt-"));

function write(file: string, text: string): string {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, text);
	return file;
}

const claudeFile = (home: string, id = CLAUDE_ID, project = "-repo") =>
	join(home, ".claude/projects", project, `${id}.jsonl`);
const codexFile = (home: string, id = CODEX_ID, day = "2026/12/01") =>
	join(home, ".codex/sessions", day, `rollout-2026-12-01T10-00-00-${id}.jsonl`);

/** A finished Claude turn with a status call in it. */
function claudeTurn(text = "Done.", sessionId = CLAUDE_ID, prompt = "u1") {
	const own = { sessionId };
	return jsonl(
		claudeUser(prompt, null, 1, "Go.", own),
		claudeReply(
			`${prompt}-call`,
			prompt,
			2,
			"tool_use",
			{
				type: "tool_use",
				id: "call-1",
				name: "mcp__phingoo__report_session_status",
				input: { state: "ready" },
			},
			own,
		),
		claudeReply(
			`${prompt}-end`,
			`${prompt}-call`,
			3,
			"end_turn",
			{ type: "text", text },
			own,
		),
	);
}

const codexTurnLines = () =>
	jsonl(
		codexTurn(1, "task_started", "t1"),
		codexTurn(3, "task_complete", "t1", { last_agent_message: "Done." }),
	);

/** Lines of other records, to push a turn's start away from the end. */
function filler(bytes: number, id = CLAUDE_ID): string {
	const line = jsonl({
		type: "progress",
		sessionId: id,
		data: "é".repeat(2000),
	});
	return line.repeat(Math.ceil(bytes / Buffer.byteLength(line)));
}

const window = { generation: 1, turn: 1, notBefore: ms(0), endedAt: ms(9) };
const read = (home: string, ref = CLAUDE, mayRead = () => true) =>
	readTurnReply({ home, ref, window, mayRead });
const completed = (text: string) => ({
	kind: "completed",
	text,
	startedAt: ms(1),
	completedAt: ms(3),
});

describe("readTurnReply", () => {
	it("reads a Claude and a Codex reply", async () => {
		const home = makeHome();
		write(claudeFile(home), claudeTurn());
		write(codexFile(home), jsonl(codexMeta()) + codexTurnLines());

		expect(await read(home)).toEqual(completed("Done."));
		expect(await read(home, CODEX)).toEqual(completed("Done."));
	});

	it("two terminals in one directory", async () => {
		const home = makeHome();
		write(claudeFile(home), claudeTurn("Mine."));
		write(claudeFile(home, OTHER_ID), claudeTurn("Theirs.", OTHER_ID));

		expect(await read(home)).toEqual(completed("Mine."));
		expect(await read(home, { ...CLAUDE, conversationId: OTHER_ID })).toEqual(
			completed("Theirs."),
		);
	});

	it("verifies the id inside the record", async () => {
		const mismatch = { kind: "unusable", reason: "identity-mismatch" };
		const home = makeHome();
		write(claudeFile(home), claudeTurn("Done.", OTHER_ID));
		write(codexFile(home), jsonl(codexMeta(OTHER_ID)) + codexTurnLines());

		expect(await read(home)).toEqual(mismatch);
		expect(await read(home, CODEX)).toEqual(mismatch);

		write(
			claudeFile(home),
			claudeTurn() + jsonl({ type: "queue-operation", sessionId: OTHER_ID }),
		);
		expect(await read(home)).toEqual(mismatch);
	});

	it("refuses a transcript that never states the bound id", async () => {
		const refused = { kind: "unusable", reason: "unverified-identity" };
		const home = makeHome();
		write(
			claudeFile(home),
			jsonl(claudeUser("u1", null, 1, "Go.", { sessionId: undefined })),
		);
		expect(await read(home)).toEqual(refused);

		for (const first of [
			"",
			"not json\n",
			jsonl({ type: "session_meta", payload: {} }),
		]) {
			write(codexFile(home), first + codexTurnLines());
			expect(await read(home, CODEX), first).toEqual(refused);
		}
	});

	it("waits for a file that has no whole line yet", async () => {
		const home = makeHome();
		write(claudeFile(home), "");
		write(codexFile(home), JSON.stringify(codexMeta()).slice(0, 40));

		expect(await read(home)).toMatchObject({ kind: "pending" });
		expect(await read(home, CODEX)).toMatchObject({ kind: "pending" });
	});

	it("never falls back to a neighbouring transcript", async () => {
		const notFound = { kind: "pending", reason: "not-found" };
		const home = makeHome();
		expect(await read(home)).toEqual(notFound);
		expect(await read(home, CODEX)).toEqual(notFound);

		write(claudeFile(home, OTHER_ID), claudeTurn("Theirs.", OTHER_ID));
		write(codexFile(home, OTHER_ID), jsonl(codexMeta(OTHER_ID)));
		write(join(home, ".claude/projects/-repo/x", `${CLAUDE_ID}.jsonl`), "{}\n");

		expect(await read(home)).toEqual(notFound);
		expect(await read(home, CODEX)).toEqual(notFound);
	});

	it("two files with one id are ambiguous", async () => {
		const ambiguous = { kind: "unusable", reason: "ambiguous-file" };
		const home = makeHome();
		write(claudeFile(home), claudeTurn());
		write(claudeFile(home, CLAUDE_ID, "-repo-worktree"), claudeTurn());
		write(codexFile(home), jsonl(codexMeta()));
		write(codexFile(home, CODEX_ID, "2026/12/02"), jsonl(codexMeta()));

		expect(await read(home)).toEqual(ambiguous);
		expect(await read(home, CODEX)).toEqual(ambiguous);
	});

	it("does not follow a symlink", async () => {
		const notFound = { kind: "pending", reason: "not-found" };
		const outside = makeHome();
		const file = write(claudeFile(outside), claudeTurn());
		write(codexFile(outside), jsonl(codexMeta()) + codexTurnLines());

		const linkedFiles = makeHome();
		mkdirSync(dirname(claudeFile(linkedFiles)), { recursive: true });
		symlinkSync(file, claudeFile(linkedFiles));
		mkdirSync(dirname(codexFile(linkedFiles)), { recursive: true });
		symlinkSync(codexFile(outside), codexFile(linkedFiles));

		const linkedFolders = makeHome();
		mkdirSync(join(linkedFolders, ".claude/projects"), { recursive: true });
		symlinkSync(dirname(file), join(linkedFolders, ".claude/projects/-repo"));
		mkdirSync(join(linkedFolders, ".codex/sessions"), { recursive: true });
		symlinkSync(
			join(outside, ".codex/sessions/2026"),
			join(linkedFolders, ".codex/sessions/2026"),
		);

		for (const home of [linkedFiles, linkedFolders]) {
			expect(await read(home)).toEqual(notFound);
			expect(await read(home, CODEX)).toEqual(notFound);
		}
	});

	it("builds no path from an id that is not a UUID", async () => {
		const home = makeHome();
		write(join(home, ".claude/x.jsonl"), claudeTurn("Done.", "../x"));

		expect(await read(home, { ...CLAUDE, conversationId: "../x" })).toEqual({
			kind: "unusable",
			reason: "invalid-id",
		});
	});

	it("finds the turn in a 3 MB transcript and gives up past 16 MB", async () => {
		const home = makeHome();
		const around = (bytes: number) => {
			const [prompt, ...rest] = claudeTurn().split(/(?<=\n)/);
			return prompt + filler(bytes) + rest.join("");
		};
		write(claudeFile(home), around(3 * MIB));
		expect(await read(home)).toEqual(completed("Done."));

		write(claudeFile(home), around(17 * MIB));
		expect(await read(home)).toEqual({
			kind: "unusable",
			reason: "no-start-in-tail",
		});

		write(claudeFile(home), filler(2 * MIB));
		expect(await read(home)).toEqual({ kind: "pending", reason: "no-start" });
	});

	it("checks a long Codex rollout against its first line", async () => {
		const home = makeHome();
		const noise = jsonl(
			codexEvent(2, "noise", { data: "é".repeat(2000) }),
		).repeat(600);
		const meta = (id: string) =>
			jsonl(codexMeta(id, { padding: "x".repeat(100_000) }));
		const [start, end] = codexTurnLines().split(/(?<=\n)/);

		// The completion lies in the first step back and the start does not.
		write(codexFile(home), meta(CODEX_ID) + start + noise + end);
		expect(await read(home, CODEX)).toEqual(completed("Done."));

		write(codexFile(home), meta(OTHER_ID) + noise + codexTurnLines());
		expect(await read(home, CODEX)).toEqual({
			kind: "unusable",
			reason: "identity-mismatch",
		});
	});

	it("does not report a reply while another line is being written", async () => {
		const home = makeHome();
		const file = write(claudeFile(home), claudeTurn());
		appendFileSync(file, '{"type":"assistant","message"');

		expect(await read(home)).toEqual({ kind: "pending", reason: "writing" });
	});

	it.each([
		// The folder of folders, the file, and two steps back from its end.
		["claude", CLAUDE, 4],
		// Four levels of folders, the file, its first line and two steps back.
		["codex", CODEX, 8],
	] as const)(
		"%s: no part of a read starts once its time is up",
		async (_, ref, parts) => {
			const home = makeHome();
			const [prompt, ...rest] = claudeTurn().split(/(?<=\n)/);
			write(claudeFile(home), prompt + filler(3 * MIB) + rest.join(""));
			const [start, end] = codexTurnLines().split(/(?<=\n)/);
			const noise = jsonl(codexEvent(2, "noise", { data: "x".repeat(4000) }));
			write(
				codexFile(home),
				jsonl(codexMeta()) + start + noise.repeat(600) + end,
			);
			for (let allowed = 0; allowed <= parts; allowed++) {
				let asked = 0;
				const mayRead = () => ++asked <= allowed;
				const reply = await read(home, ref, mayRead);
				expect(reply, `${allowed} parts`).toEqual(
					allowed < parts
						? { kind: "pending", reason: "read-timeout" }
						: completed("Done."),
				);
				expect(asked).toBe(Math.min(allowed + 1, parts));
			}
		},
	);
});

describe("findStatusCall", () => {
	const find = (
		home: string,
		extra: Partial<Parameters<typeof findStatusCall>[0]> = {},
	) =>
		findStatusCall({
			home,
			ref: CLAUDE,
			notBefore: ms(0),
			state: "ready",
			atMs: ms(6),
			used: new Set(),
			mayRead: () => true,
			...extra,
		});

	it("finds nothing once its time is up", async () => {
		const home = makeHome();
		write(claudeFile(home), claudeTurn());
		let asked = 0;
		expect(await find(home, { mayRead: () => ++asked <= 2 })).toBeNull();
		expect(asked).toBe(3);
	});

	it("takes only a call made shortly before the report and after its last one", async () => {
		const home = makeHome();
		write(claudeFile(home), claudeTurn());

		expect(await find(home, { atMs: ms(7) })).toBe("call-1");
		expect(await find(home, { atMs: ms(7) + 1 })).toBeNull();
		expect(await find(home, { after: ms(2) - 1 })).toBe("call-1");
		expect(await find(home, { after: ms(2) })).toBeNull();
	});

	it("finds a status call only in the current turn and only once", async () => {
		const home = makeHome();
		write(claudeFile(home), claudeTurn());

		expect(await find(home)).toBe("call-1");
		expect(await find(home, { state: "waiting" })).toBeNull();
		expect(await find(home, { atMs: ms(1) })).toBeNull();
		expect(await find(home, { used: new Set(["call-1"]) })).toBeNull();
		expect(await find(home, { notBefore: ms(2) })).toBeNull();

		appendFileSync(
			claudeFile(home),
			jsonl(claudeUser("u2", "u1-end", 5, "Next.")),
		);
		expect(await find(home)).toBeNull();
	});

	it("returns the latest unused call", async () => {
		const home = makeHome();
		const call = (s: number, id: string) =>
			codexEvent(s, "item_completed", {
				turn_id: "t1",
				item: {
					type: "McpToolCall",
					id,
					tool: "report_session_status",
					arguments: { state: "ready" },
				},
			});
		write(
			codexFile(home),
			jsonl(
				codexMeta(),
				codexTurn(1, "task_started", "t1"),
				call(2, "first"),
				call(3, "second"),
				call(8, "late"),
			),
		);
		const codex = { ref: CODEX, atMs: ms(4) };

		expect(await find(home, codex)).toBe("second");
		expect(await find(home, { ...codex, used: new Set(["second"]) })).toBe(
			"first",
		);
	});

	it("applies the same identity and file checks", async () => {
		const home = makeHome();
		expect(await find(home)).toBeNull();

		write(claudeFile(home), claudeTurn("Done.", OTHER_ID));
		expect(await find(home)).toBeNull();

		write(claudeFile(home), claudeTurn());
		write(claudeFile(home, CLAUDE_ID, "-twin"), claudeTurn());
		expect(await find(home)).toBeNull();
	});
});
