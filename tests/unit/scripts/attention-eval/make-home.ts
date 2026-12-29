// Invented conversations, laid out as each CLI stores them.
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export type Turn = {
	reply?: string;
	/** The state of a status call made during the turn. */
	report?: string | string[];
};

export const uuid = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export const makeHome = () => mkdtempSync(join(tmpdir(), "hist-"));

export const hash = (id: string) =>
	createHash("sha256").update(id).digest("hex").slice(0, 12);

const BASE = Date.UTC(2020, 0, 1);
const iso = (ms: number) => new Date(ms).toISOString();
const lines = (records: object[]) =>
	records.map((record) => `${JSON.stringify(record)}\n`).join("");

export function write(file: string, text: string, mtime?: number): string {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, text);
	if (mtime !== undefined) utimesSync(file, mtime, mtime);
	return file;
}

const reportsOf = (turn: Turn) =>
	turn.report === undefined ? [] : [turn.report].flat();

export function claudeText(
	id: string,
	turns: readonly Turn[],
	from = BASE,
): string {
	let parent: string | null = null;
	const records: object[] = [];
	const add = (name: string, at: number, record: object) => {
		const own = `${id}-${name}`;
		records.push({
			uuid: own,
			parentUuid: parent,
			isSidechain: false,
			sessionId: id,
			timestamp: iso(at),
			version: "2.1.358",
			entrypoint: "cli",
			...record,
		});
		parent = own;
	};
	turns.forEach((turn, i) => {
		const at = from + i * 60_000;
		add(`u${i}`, at, {
			type: "user",
			message: { role: "user", content: `request ${i}` },
		});
		reportsOf(turn).forEach((state, k) => {
			add(`c${i}-${k}`, at + 1_000 + k, {
				type: "assistant",
				message: {
					id: `call-${i}-${k}`,
					content: [
						{
							type: "tool_use",
							id: `tool-${i}-${k}`,
							name: "mcp__phingoo__report_session_status",
							input: { state },
						},
					],
					stop_reason: "tool_use",
				},
			});
		});
		if (turn.reply !== undefined) {
			add(`a${i}`, at + 2_000, {
				type: "assistant",
				message: {
					id: `reply-${i}`,
					content: [{ type: "text", text: turn.reply }],
					stop_reason: "end_turn",
				},
			});
		}
	});
	return lines(records);
}

export function codexText(
	id: string,
	turns: readonly Turn[],
	meta: object = {},
): string {
	const records: object[] = [
		{
			timestamp: iso(BASE),
			type: "session_meta",
			payload: {
				id,
				cli_version: "0.179.0",
				originator: "codex-tui",
				source: "cli",
				...meta,
			},
		},
	];
	const event = (at: number, payload: object) =>
		records.push({ timestamp: iso(at), type: "event_msg", payload });
	turns.forEach((turn, i) => {
		const at = BASE + i * 60_000;
		const turn_id = `${id}-t${i}`;
		const own = { turn_id, root_turn_id: turn_id };
		event(at, { type: "task_started", ...own, started_at: at / 1000 });
		event(at, {
			type: "item_completed",
			turn_id,
			item: {
				type: "UserMessage",
				content: [{ type: "text", text: `request ${i}` }],
			},
		});
		reportsOf(turn).forEach((state, k) => {
			event(at + 1_000 + k, {
				type: "item_completed",
				turn_id,
				item: {
					type: "McpToolCall",
					id: `call-${i}-${k}`,
					tool: "report_session_status",
					status: "completed",
					arguments: { state },
				},
			});
		});
		if (turn.reply !== undefined) {
			event(at + 2_000, {
				type: "task_complete",
				...own,
				completed_at: at / 1000 + 2,
				last_agent_message: turn.reply,
			});
		}
	});
	return lines(records);
}

/**
 * A rollout forked from `parent` 2.5 s after that one's first turn began, with
 * turns of its own from a minute later on. The copied lines get the fork's time.
 * One that is not `named` holds the parent's turns and nothing about the parent.
 */
export function codexFork(
	id: string,
	parent: { id: string; text: string },
	turns: readonly Turn[],
	named = true,
): string {
	const madeAt = iso(BASE + 2_500);
	const [first, ...own] = codexText(id, [{}, ...turns], {
		timestamp: madeAt,
		...(named && { forked_from_id: parent.id }),
	}).split(/(?<=\n)/);
	const copied = parent.text
		.replace(/(?<=^\{"timestamp":")[^"]+/gm, () => madeAt)
		.split(/(?<=\n)/)
		.slice(named ? 0 : 1);
	return [first, ...copied, ...own.slice(2)].join("");
}

export const claudeFile = (home: string, id: string) =>
	join(home, ".claude/projects/-repo", `${id}.jsonl`);

export const codexFile = (home: string, id: string) =>
	join(
		home,
		".codex/sessions/2020/01/01",
		`rollout-2020-01-01T00-00-00-${id}.jsonl`,
	);

/** The records of `text` as a session of its own kind would write them. */
export const startedBy = (entrypoint: string | null, text: string) =>
	text.replaceAll(
		',"entrypoint":"cli"',
		entrypoint === null ? "" : `,"entrypoint":"${entrypoint}"`,
	);

/** A fork keeps each copied record's UUID and time under its own session ID. */
export const forked = (from: string, to: string, text: string) =>
	text.replaceAll(`"sessionId":"${from}"`, `"sessionId":"${to}"`);

export function claude(
	home: string,
	id: string,
	turns: readonly Turn[],
	mtime?: number,
): void {
	write(claudeFile(home, id), claudeText(id, turns), mtime);
}

export function codex(
	home: string,
	id: string,
	turns: readonly Turn[],
	mtime?: number,
): void {
	write(codexFile(home, id), codexText(id, turns), mtime);
}
