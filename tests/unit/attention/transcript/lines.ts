import { readFileSync } from "node:fs";
import path from "node:path";

export const CLAUDE_ID = "11111111-1111-4111-8111-111111111111";
export const CODEX_ID = "22222222-2222-4222-8222-222222222222";

export function fixture(provider: "claude" | "codex"): string {
	return readFileSync(
		path.resolve(
			__dirname,
			`../../../fixtures/attention/transcript/${provider}-session.jsonl`,
		),
		"utf8",
	);
}

export function jsonl(...lines: object[]): string {
	return lines.map((l) => `${JSON.stringify(l)}\n`).join("");
}

/** Epoch ms of second `s` of the invented session. */
export function ms(s: number): number {
	return Date.UTC(2026, 11, 1, 10, 0, s);
}

export function iso(s: number): string {
	return new Date(ms(s)).toISOString();
}

function claudeBase(uuid: string, parentUuid: string | null, s: number) {
	return {
		uuid,
		parentUuid,
		isSidechain: false,
		sessionId: CLAUDE_ID,
		timestamp: iso(s),
		version: "2.1.358",
	};
}

export function claudeUser(
	uuid: string,
	parent: string | null,
	s: number,
	content: unknown = "Do the thing.",
	extra: object = {},
) {
	return {
		...claudeBase(uuid, parent, s),
		type: "user",
		message: { role: "user", content },
		...extra,
	};
}

export function claudeReply(
	uuid: string,
	parent: string | null,
	s: number,
	stop: string | null,
	block: object = { type: "text", text: "Done." },
	extra: object = {},
) {
	return {
		...claudeBase(uuid, parent, s),
		type: "assistant",
		message: {
			id: `msg-${uuid}`,
			role: "assistant",
			content: [block],
			stop_reason: stop,
		},
		...extra,
	};
}

export function codexMeta(id: string = CODEX_ID, extra: object = {}) {
	return {
		timestamp: iso(0),
		type: "session_meta",
		payload: { id, cli_version: "0.179.0", ...extra },
	};
}

export function codexEvent(s: number, type: string, payload: object = {}) {
	return {
		timestamp: iso(s),
		type: "event_msg",
		payload: { type, ...payload },
	};
}

export function codexTurn(
	s: number,
	type: "task_started" | "task_complete" | "turn_aborted",
	turn: string,
	payload: object = {},
) {
	return codexEvent(s, type, {
		turn_id: turn,
		root_turn_id: turn,
		...payload,
	});
}
