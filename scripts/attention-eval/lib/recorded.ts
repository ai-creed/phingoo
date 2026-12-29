// What captures and recordings hold and which states we give, to know them in a
// text. The labeller loads this, so it must load nothing that reads either.
import {
	captureRecordOf,
	type Stored,
} from "../../../services/attention/shadow/capture-schema.js";
import type { JsonObject } from "../../../services/attention/transcript/types.js";
import type {
	CandidateState,
	ScreenState,
} from "../../../services/attention/types.js";
import type { SessionEvent } from "./corpus.js";
import { jsonIn, withEscapesUndone } from "./json-in-text.js";
import type { Label } from "./labeller.js";
import type { LabelState } from "./labels.js";
import type { PredictedEntry } from "./replay.js";

/** Every state we have; one that is added or dropped fails to compile here. */
export const STATES: Record<
	| CandidateState
	| Label
	| LabelState
	| PredictedEntry["capability"]
	| ScreenState
	| Stored<"report">["state"]
	| Stored<"shown">["state"],
	true
> = {
	actionRequired: true,
	active: true,
	"conversational-waiting": true,
	done: true,
	exited: true,
	"explicit-waiting": true,
	failed: true,
	idle: true,
	menu: true,
	none: true,
	ready: true,
	"turn-end": true,
	uncertain: true,
	unknown: true,
	waiting: true,
	working: true,
};

export function isSessionEvent(value: unknown): value is SessionEvent {
	const e = value as Partial<SessionEvent> | null;
	return (
		typeof e?.ts === "number" &&
		typeof e.kind === "string" &&
		typeof e.name === "string"
	);
}

/** Whether it is a record, an event, a screen or the header of a cast. */
function isRecordedValue(value: object): boolean {
	const o = value as JsonObject;
	const isHeader =
		[1, 2, 3].includes(o.version as number) &&
		("width" in o || "term" in o || "stdout" in o);
	return (
		captureRecordOf(o) !== null ||
		isSessionEvent(o) ||
		isHeader ||
		(Array.isArray(o.lines) && "cols" in o)
	);
}

// The lines of a cast, and the rest as code or with a part cut off.
const MARK = "[\"'`]";
const NUMBER = "[-+.]?\\d";
const field = (names: string, value: string) =>
	`(?<![A-Za-z0-9_])(?:${names})${MARK}?\\s*[:=]\\s*${value}`;
const RECORD = [
	field(
		"type",
		`${MARK}?(?:candidate|report|shown|snapshot|gap|dropped)(?![A-Za-z0-9_-])`,
	),
	field("ts", NUMBER),
].map((pattern) => new RegExp(pattern));
const PARTS = [
	field("cursorRow|cursorCol", NUMBER),
	field("altScreen", "(?:true|false)"),
	field("lines", `\\[\\s*${MARK}`),
	field("ts", `${NUMBER}[^\\s,]*\\s*,\\s*${MARK}?kind${MARK}?\\s*[:=]`),
	field("version", `[123]\\s*,\\s*${MARK}?(?:width|term)${MARK}?\\s*[:=]`),
	field("stdout", "\\[\\s*\\["),
	// Whatever stands for the time, in a list or a tuple, but not in a call.
	`(?:\\[|(?<!\\w)\\()\\s*[^\\s,[\\]()"'\`]+\\s*,\\s*${MARK}[oirmx]${MARK}\\s*,\\s*${MARK}`,
].map((pattern) => new RegExp(pattern));

/** Whether a text holds a part of a capture or of a recorded terminal. */
export const isRecorded = (text: string) =>
	withEscapesUndone(text).some(
		(plain) =>
			RECORD.every((pattern) => pattern.test(plain)) ||
			PARTS.some((pattern) => pattern.test(plain)) ||
			jsonIn(plain).some(isRecordedValue),
	);
