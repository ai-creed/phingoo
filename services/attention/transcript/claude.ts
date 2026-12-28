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

const INTERRUPTED = "[Request interrupted by user";
// What a slash or shell command printed is written as a user record too.
const COMMAND_OUTPUT = /^<(local-command|bash)-std(out|err)>/;

type TurnEnd = Extract<TranscriptRecord, { kind: "turn-end" }>;

function isPrompt(record: JsonObject, content: unknown): boolean {
	if (record.type !== "user" || record.isSidechain === true) return false;
	if (record.isMeta === true || record.isCompactSummary === true) return false;
	if (
		Array.isArray(content) &&
		content.some((block) => asObject(block)?.type === "tool_result")
	) {
		return false;
	}
	const text = blockText(content);
	return !text.startsWith(INTERRUPTED) && !COMMAND_OUTPUT.test(text);
}

function turnEnd(
	record: JsonObject,
	message: JsonObject,
	turnId: string | null,
	at: number,
): TurnEnd | null {
	const end = (outcome: "truncated" | "refused" | "error"): TurnEnd => ({
		kind: "turn-end",
		turnId,
		at,
		outcome,
	});
	if (record.isApiErrorMessage === true) return end("error");
	switch (message.stop_reason) {
		case "max_tokens":
		case "model_context_window_exceeded":
			return end("truncated");
		case "refusal":
			return end("refused");
		case "end_turn":
		case "stop_sequence": {
			const text = blockText(message.content);
			return text.trim() === ""
				? { kind: "turn-end", turnId, at, outcome: "empty" }
				: { kind: "turn-end", turnId, at, outcome: "completed", text };
		}
		default:
			return null;
	}
}

/** One message is written as one line per content block. */
function merge(first: TurnEnd, next: TurnEnd): TurnEnd {
	if (next.outcome === "empty") return { ...first, at: next.at };
	if (first.outcome === "completed" && next.outcome === "completed") {
		return { ...next, text: `${first.text}\n${next.text}` };
	}
	return next;
}

function selfReports(
	content: unknown,
	turnId: string | null,
	at: number,
): TranscriptRecord[] {
	if (!Array.isArray(content)) return [];
	return content.flatMap((raw): TranscriptRecord[] => {
		const block = asObject(raw);
		const name = asString(block?.name);
		const callId = asString(block?.id);
		const state = asString(asObject(block?.input)?.state);
		return block?.type === "tool_use" &&
			name?.endsWith(`__${STATUS_TOOL}`) &&
			callId !== null &&
			state !== null
			? [{ kind: "self-report", turnId, callId, at, state }]
			: [];
	});
}

export function parseClaudeTranscript(
	text: string,
	conversationId: string,
): ParsedTranscript {
	const records: TranscriptRecord[] = [];
	// A record belongs to the turn of the prompt its parent chain leads to.
	const turnOf = new Map<string, string | null>();
	// The turn end that a later line of the same message may still add to.
	let open = null as { messageId: string; index: number } | null;

	for (const record of jsonLines(text)) {
		const message =
			record.type === "user" || record.type === "assistant"
				? asObject(record.message)
				: null;
		const sessionId = asString(record.sessionId);
		if (message && sessionId !== null && sessionId !== conversationId) {
			return { ok: false, reason: "identity-mismatch" };
		}
		const uuid = asString(record.uuid);
		const parent =
			asString(record.parentUuid) ?? asString(record.logicalParentUuid);
		const prompt = message !== null && isPrompt(record, message.content);
		const turnId = prompt
			? uuid
			: ((parent === null ? null : turnOf.get(parent)) ?? null);
		if (uuid !== null) turnOf.set(uuid, turnId);
		if (!message || record.isSidechain === true) continue;

		const at = epochMs(record.timestamp);
		const activity: TranscriptRecord = {
			kind: "activity",
			turnId,
			at: at ?? 0,
		};
		if (at === null) {
			records.push(activity);
			continue;
		}

		if (record.type === "user") {
			if (prompt) {
				records.push({
					kind: "turn-start",
					turnId,
					at,
					text: blockText(message.content),
				});
			} else if (blockText(message.content).startsWith(INTERRUPTED)) {
				records.push({
					kind: "turn-end",
					turnId,
					at,
					outcome: "interrupted",
				});
			} else {
				records.push(activity);
			}
			continue;
		}

		const end = turnEnd(record, message, turnId, at);
		if (!end) {
			records.push(activity, ...selfReports(message.content, turnId, at));
			continue;
		}
		const messageId = asString(message.id);
		if (
			messageId !== null &&
			open?.messageId === messageId &&
			open.index === records.length - 1
		) {
			records[open.index] = merge(records[open.index] as TurnEnd, end);
			continue;
		}
		records.push(end);
		open = messageId === null ? null : { messageId, index: records.length - 1 };
	}
	return { ok: true, records };
}
