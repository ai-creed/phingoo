/**
 * One thing a conversation's transcript shows. `at` is the record's own time in
 * epoch ms; `turnId` is null when a record cannot be tied to a turn.
 */
export type TranscriptRecord =
	| {
			kind: "turn-start";
			turnId: string | null;
			at: number;
			text: string;
	  }
	| { kind: "activity"; turnId: string | null; at: number }
	| {
			kind: "self-report";
			turnId: string | null;
			callId: string;
			at: number;
			state: string;
	  }
	| {
			kind: "turn-end";
			turnId: string | null;
			at: number;
			outcome: "completed";
			text: string;
	  }
	| {
			kind: "turn-end";
			turnId: string | null;
			at: number;
			outcome: "interrupted" | "truncated" | "refused" | "empty" | "error";
	  };

export type ParsedTranscript =
	| { ok: true; records: TranscriptRecord[] }
	| { ok: false; reason: "identity-mismatch" | "subagent-transcript" };

export type JsonObject = Record<string, unknown>;

export const STATUS_TOOL = "report_session_status";

export function asObject(value: unknown): JsonObject | null {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as JsonObject)
		: null;
}

export function asString(value: unknown): string | null {
	return typeof value === "string" ? value : null;
}

/** The text blocks of a message content, whole. */
export function blockText(content: unknown, separator = "\n"): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map(asObject)
		.filter((block) => block?.type === "text")
		.map((block) => asString(block?.text) ?? "")
		.join(separator);
}

export function epochMs(value: unknown): number | null {
	const at = typeof value === "string" ? Date.parse(value) : Number.NaN;
	return Number.isFinite(at) ? at : null;
}

/**
 * The records of a JSON-lines file. A last line without its newline may still
 * be being written, and a damaged line must not cost the rest of the file.
 */
export function jsonLines(text: string): JsonObject[] {
	const records: JsonObject[] = [];
	for (const line of text.split("\n").slice(0, -1)) {
		try {
			const record = asObject(JSON.parse(line));
			if (record) records.push(record);
		} catch {
			// Skipped.
		}
	}
	return records;
}
