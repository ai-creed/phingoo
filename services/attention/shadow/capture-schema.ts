// What one line of a capture file may hold, for the store, which removes only
// files that begin with such a line, and for whoever reads them.
import { asObject } from "../transcript/types.js";
import type { AttentionProvider, CandidateState } from "../types.js";
import type { CaptureRecord, ReportAttribution } from "./capture-store.js";

export type ReportedState = "active" | "waiting" | "ready" | "failed";
export type Shown = {
	state: "actionRequired" | "ready" | "active" | "idle" | "exited" | "none";
	source: "session" | "process" | "none";
};

type Check = (value: unknown) => boolean;
type RecordType = CaptureRecord["type"];
type RecordOf<T extends RecordType> = Extract<CaptureRecord, { type: T }>;
type Attribution<T> = Extract<ReportAttribution, { kind: T }>;
/** A check of every field, so that one that is added or dropped fails to compile. */
type Fields<T> = Record<keyof T, Check>;

const number: Check = (value) => Number.isFinite(value);
const text: Check = (value) => typeof value === "string";
/** Every string a report may print: no spaces and no slashes. */
const word: Check = (value) =>
	typeof value === "string" && /^[\w.:-]{1,64}$/.test(value);
/** The same for every word that a field can hold. */
const oneOf =
	<T extends string>(words: Record<T, true>): Check =>
	(value) =>
		typeof value === "string" && Object.hasOwn(words, value);
const holds =
	<T>(fields: Fields<T>): Check =>
	(value) => {
		const o = asObject(value);
		return (
			o !== null &&
			Object.entries<Check>(fields).every(([name, check]) => check(o[name]))
		);
	};

const provider = oneOf<AttentionProvider>({ claude: true, codex: true });
const confirmed = holds<Attribution<"confirmed">>({
	kind: oneOf({ confirmed: true }),
	terminalSessionId: word,
	provider,
	conversationId: text,
	generation: number,
	turn: number,
	turnStartedAt: number,
});
const ambiguous = holds<Attribution<"ambiguous">>({
	kind: oneOf({ ambiguous: true }),
	reason: oneOf<Attribution<"ambiguous">["reason"]>({
		"no-agent": true,
		"several-agents": true,
		"unpublished-terminal": true,
		unbound: true,
		"no-open-turn": true,
		"not-in-transcript": true,
	}),
});

const RECORDS: { [T in RecordType]: Check } = {
	candidate: holds<RecordOf<"candidate">>({
		type: text,
		ts: number,
		terminalSessionId: word,
		worktreeId: text,
		provider,
		state: oneOf<CandidateState>({
			working: true,
			"explicit-waiting": true,
			"conversational-waiting": true,
			ready: true,
			failed: true,
			idle: true,
			unknown: true,
		}),
		rule: word,
		since: number,
		emittedAt: number,
		generation: number,
		turn: number,
	}),
	report: holds<RecordOf<"report">>({
		type: text,
		ts: number,
		worktreeId: text,
		state: oneOf<ReportedState>({
			active: true,
			waiting: true,
			ready: true,
			failed: true,
		}),
		attribution: (value) => confirmed(value) || ambiguous(value),
	}),
	shown: holds<RecordOf<"shown">>({
		type: text,
		ts: number,
		worktreeId: text,
		state: oneOf<Shown["state"]>({
			actionRequired: true,
			ready: true,
			active: true,
			idle: true,
			exited: true,
			none: true,
		}),
		source: oneOf<Shown["source"]>({
			session: true,
			process: true,
			none: true,
		}),
	}),
	snapshot: holds<RecordOf<"snapshot">>({
		type: text,
		ts: number,
		terminalSessionId: word,
		reason: oneOf<RecordOf<"snapshot">["reason"]>({
			transition: true,
			disagreement: true,
			random: true,
		}),
		frame: holds<RecordOf<"snapshot">["frame"]>({
			cols: number,
			rows: number,
			lines: (value) => Array.isArray(value) && value.every(text),
			cursorRow: number,
			cursorCol: number,
			altScreen: (value) => typeof value === "boolean",
			title: (value) => value === null || text(value),
		}),
	}),
	gap: holds<RecordOf<"gap">>({
		type: text,
		ts: number,
		terminalSessionId: word,
		kind: oneOf<RecordOf<"gap">["kind"]>({
			"missing-frame": true,
			"late-wake": true,
		}),
		lateMs: number,
	}),
	dropped: holds<RecordOf<"dropped">>({
		type: text,
		ts: number,
		count: number,
	}),
};

/** `null` for a value that the store does not write. */
export function captureRecordOf(value: unknown): CaptureRecord | null {
	const type = asObject(value)?.type;
	if (typeof type !== "string" || !Object.hasOwn(RECORDS, type)) return null;
	return RECORDS[type as RecordType](value) ? (value as CaptureRecord) : null;
}
