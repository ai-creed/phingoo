import {
	asObject,
	asString,
	blockText,
	epochMs,
	type JsonObject,
	jsonLines,
	type ParsedTranscript,
	STATUS_TOOL,
	type TranscriptRecord,
} from "./types.js";

type TurnStart = Extract<TranscriptRecord, { kind: "turn-start" }>;

const TURN_EVENTS = new Set(["task_started", "task_complete", "turn_aborted"]);

/**
 * A fork copies its parent's turns under the fork's own line times, while the
 * payload keeps the original ones, in whole seconds. A rollout's own events are
 * written within 1.2 s of their payload time; copied ones are 4 s old or more.
 */
const INHERITED_AFTER_MS = 3000;

function inherited(payload: JsonObject, at: number): boolean {
	const happened =
		payload.type === "task_started" ? payload.started_at : payload.completed_at;
	return (
		typeof happened === "number" && at - happened * 1000 > INHERITED_AFTER_MS
	);
}

function turnEvent(
	payload: JsonObject,
	turnId: string | null,
	at: number,
): TranscriptRecord {
	if (payload.type === "task_started") {
		return { kind: "turn-start", turnId, at, text: "" };
	}
	const end = { kind: "turn-end", turnId, at } as const;
	if (payload.type === "turn_aborted") {
		return { ...end, outcome: "interrupted" };
	}
	if (payload.error) return { ...end, outcome: "error" };
	const text = asString(payload.last_agent_message);
	return text === null || text.trim() === ""
		? { ...end, outcome: "empty" }
		: { ...end, outcome: "completed", text };
}

function selfReport(
	payload: JsonObject,
	item: JsonObject,
	turnId: string | null,
	at: number,
): TranscriptRecord | null {
	const callId = asString(item.id);
	const state = asString(asObject(item.arguments)?.state);
	if (
		item.type !== "McpToolCall" ||
		item.tool !== STATUS_TOOL ||
		item.status === "failed" ||
		callId === null ||
		state === null
	) {
		return null;
	}
	const startedAt = payload.started_at_ms;
	return {
		kind: "self-report",
		turnId,
		callId,
		at: typeof startedAt === "number" ? startedAt : at,
		state,
	};
}

export function parseCodexRollout(
	text: string,
	conversationId: string,
): ParsedTranscript {
	const records: TranscriptRecord[] = [];
	const starts = new Map<string, TurnStart>();
	// A forked rollout opens with its own identity, then copies its parents'.
	let lineage: Set<unknown> | null = null;
	// A subagent's rollout says where its own history begins.
	let ownFrom = 0;

	for (const record of jsonLines(text)) {
		const payload = asObject(record.payload);
		if (!payload) continue;
		if (record.type === "session_meta") {
			const id = asString(payload.id);
			if (id === null) continue;
			if (lineage ? !lineage.has(id) : id !== conversationId) {
				return { ok: false, reason: "identity-mismatch" };
			}
			if (!lineage) {
				lineage = new Set([id]);
				const start = payload.subagent_history_start_ordinal;
				if (typeof start === "number") ownFrom = start;
			}
			lineage.add(payload.forked_from_id);
			continue;
		}
		if (typeof record.ordinal === "number" && record.ordinal < ownFrom) {
			continue;
		}

		const at = epochMs(record.timestamp);
		const turnId = asString(payload.turn_id);
		const activity: TranscriptRecord = {
			kind: "activity",
			turnId,
			at: at ?? 0,
		};
		if (record.type === "response_item") {
			records.push(activity);
			continue;
		}
		if (record.type !== "event_msg") continue;

		if (TURN_EVENTS.has(payload.type as string)) {
			if (at !== null && inherited(payload, at)) continue;
			const root = asString(payload.root_turn_id);
			if (at === null || (root !== null && root !== turnId)) {
				records.push(activity);
				continue;
			}
			const event = turnEvent(payload, turnId, at);
			if (event.kind === "turn-start" && turnId !== null) {
				starts.set(turnId, event);
			}
			records.push(event);
			continue;
		}

		if (payload.type !== "item_completed") continue;
		const item = asObject(payload.item);
		records.push(activity);
		if (!item || at === null) continue;
		if (item.type === "UserMessage") {
			const start = turnId === null ? undefined : starts.get(turnId);
			if (start && start.text === "") start.text = blockText(item.content);
		}
		const report = selfReport(payload, item, turnId, at);
		if (report) records.push(report);
	}
	return { ok: true, records };
}
