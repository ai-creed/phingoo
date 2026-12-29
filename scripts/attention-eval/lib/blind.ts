// What a labeller may see of an example: its own request and final reply,
// without the agent's status reports or our detector's words.
import type { HistoricalExample } from "./history.js";
import { jsonAt, withEscapesUndone } from "./json-in-text.js";
import { isRecorded, STATES } from "./recorded.js";

export const EXCERPT_OPEN = "<<<EXCERPT-DATA";
export const EXCERPT_CLOSE = "EXCERPT-DATA>>>";
export const MAX_EXCERPT_CHARS = 60_000;

/** Why an example is refused; the first that applies counts. */
export const REFUSAL_CAUSES = [
	"length",
	"recording",
	"status mention",
	"state word",
	"other",
] as const;
export type RefusalCause = (typeof REFUSAL_CAUSES)[number];

const STATE_PAIR =
	/\\?["']state\\?["']\s*:\s*\\?["']|\bstate\s*:\s*["'](?:active|waiting|ready|failed)["']/;
const statePattern = (states: string[]) =>
	states.map((state) => state.replace(/-|(?=[A-Z])/g, "[-_ ]?")).join("|");
const ALL_STATES = Object.keys(STATES);
const GAP = "[^a-z0-9]{0,24}";
const LINK = `(?:(?:as|is|are|was|were|be|now|set|to)(?![a-z])${GAP}){0,3}`;
/** The fields that only our own tools fill in. */
const OWN_FIELD = `(?:verdict|intent|candidate|self[\\s_-]*report(?:s|ed)?|predict(?:ions?|ed)|label(?:s|l?ed)?|capability)(?:${GAP}(?:state|status|capability|value))?(?![a-z])`;
const inWords = (name: string) => name.replace(/([a-z])([A-Z])/g, "$1_$2");
/** The fields that give the answer away, each with the states it may hold. */
const ANSWERS = [
	{ field: OWN_FIELD, state: statePattern(ALL_STATES), isOwn: true },
	{
		field: "(?:state|status)(?![a-z])",
		// Agents end many a reply with "Status: done".
		state: statePattern(ALL_STATES.filter((state) => state !== "done")),
		isOwn: false,
	},
].map(({ field, state, isOwn }) => ({
	isOwn,
	/** The state right after the field, however the two are punctuated. */
	near: new RegExp(
		`${field}(?:${GAP}${LINK}|[^a-z0-9\\s]{0,8}\\s*[:=]\\s*[^a-z0-9\\s]{0,8})(?:${state})(?![a-z])`,
		"i",
	),
	field: new RegExp(field, "i"),
	state: new RegExp(`^[^a-z0-9]*(?:${state})[^a-z0-9]*$`, "i"),
}));

const OWN_STATE = statePattern(ALL_STATES);
/** A field of our own with an object or a list behind it. */
const OWN_OPENING = new RegExp(
	`${OWN_FIELD}[\\w$-]{0,40}["'\`]?\\s*[:=]\\s*(?=[[{(])`,
	"gi",
);
/** A state that stands alone as a value or a name, as in JSON or code. */
const STATE_VALUE = new RegExp(
	`["'\`:=,[({]\\s*(?:${OWN_STATE})\\s*(?:["'\`:,}\\])]|$)`,
	"im",
);
/** A line of YAML whose value is in the lines indented under it. */
const YAML_PARENT = /^[ \t]*(?:- +)?["']?([\w-]+)["']?[ \t]*:[ \t]*$/;

/** Whether a line indented under a field of our own ends with a state. */
function blockHoldsState(text: string): boolean {
	const [{ field, state }] = ANSWERS;
	let under = Infinity;
	for (const line of text.split("\n")) {
		const indent = line.search(/[^ \t]/);
		if (indent < 0) continue;
		if (indent > under) {
			if (state.test(line.trimEnd().split(/[ \t]/).at(-1)!)) return true;
			continue;
		}
		const name = YAML_PARENT.exec(line)?.[1];
		under = name && field.test(inWords(name)) ? indent : Infinity;
	}
	return false;
}

/** Whether a value of ours that is cut off or broken goes on to hold a state. */
function brokenHoldsState(text: string, whole: Map<number, object>): boolean {
	for (const { 0: name, index } of text.matchAll(OWN_OPENING)) {
		const start = index + name.length;
		// Where it ends is not known, so it reaches to the end of the text.
		if (!whole.has(start)) return STATE_VALUE.test(text.slice(start));
	}
	return false;
}

/**
 * Whether such a field is followed by a state or, in JSON, holds one at any
 * depth. For a field of our own any state in the same object will do.
 */
function namesState(text: string): boolean {
	const json = jsonAt(text);
	if (blockHoldsState(text) || brokenHoldsState(text, json)) return true;
	return ANSWERS.some(({ near, field, state, isOwn }) => {
		if (near.test(text)) return true;
		const named = new Set<unknown>();
		const holding = new Set<unknown>();
		const isState = (value: unknown) =>
			holding.has(value) || (typeof value === "string" && state.test(value));
		const isNamed = (value: unknown) =>
			named.has(value) ||
			(typeof value === "string" && field.test(inWords(value)));
		return [...json.values()].some((outer) => {
			for (const [name, value] of Object.entries(outer)) {
				if (isState(value) || isState(name)) holding.add(outer);
				if (isNamed(name) || isNamed(value)) named.add(outer);
				if (isNamed(name) && isState(value)) return true;
			}
			return isOwn && holding.has(outer) && named.has(outer);
		});
	});
}

/** The status tool's name, or words built from it. */
const STATUS_MENTION = /session[\s_-]*status/i;
const DETECTOR_WORDS =
	/\b(?:intent\.[a-z-]+|claude\.(?:api-error|background-agent|dialog|exited|idle-prompt|permission-behind-popup|popup|press-enter|spinner-behind-popup|spinner|unidentified-dialog|user-menu)|codex\.(?:approval|config-error|error-cell|exited|footer-interrupt|idle-composer|prompt-pending|question|reconnecting|startup-dialog|status-line-truncated|status-line|title-spinner|unread-dialog|user-menu|waiting-for-startup)|conversation\.rebound|reply\.api-error|terminal\.exit|tracking\.ended|turn-end\.unverified|(?:explicit|conversational)[-_ ]waiting)\b|\bverdict\s*[=:]\s*[a-z-]+/gi;
/** A line that would pass for the start of a part of the excerpt. */
const SECTION_LINE = /^[ \t]*\[(?:request|final reply)\][ \t]*$/im;
/** An `@` the CLI could read as a mention; one inside an address stays. */
const MENTION = /(?<![A-Za-z0-9])@(?=\S)|@(?![A-Za-z0-9\s])/g;

function dropDetectorWords(text: string): string {
	return text.replace(DETECTOR_WORDS, "").replace(MENTION, "@ ").trim();
}

/**
 * A status report refuses the text and is not cut out of it: the cut could take
 * apart what tells that something around it gives the answer away.
 */
function causeIn(texts: readonly string[]): RefusalCause | null {
	const all = texts.flatMap(withEscapesUndone);
	const any = (pattern: RegExp) => all.some((text) => pattern.test(text));
	if (any(STATUS_MENTION)) return "status mention";
	if (any(STATE_PAIR) || all.some(namesState)) return "state word";
	// The delimiters' own word could close the data block early.
	if (any(SECTION_LINE) || any(/^$|EXCERPT-DATA/)) return "other";
	return null;
}

export function blindExcerpt(
	e: HistoricalExample,
): { ok: true; excerpt: string } | { ok: false; cause: RefusalCause } {
	// Refused before any pattern runs over it.
	if (e.request.length + e.reply.length > MAX_EXCERPT_CHARS) {
		return { ok: false, cause: "length" };
	}
	// Before anything is cut: what a cut leaves of a record is not known as one.
	if (isRecorded(e.request) || isRecorded(e.reply)) {
		return { ok: false, cause: "recording" };
	}
	const [request, reply] = [e.request, e.reply].map(dropDetectorWords);
	// Also as it was before our words were cut: a verdict could go with them.
	const cause = causeIn([e.request, e.reply, request, reply]);
	if (cause) return { ok: false, cause };
	// One that is left was escaped, and nothing is cut out of an escaped text.
	const plain = [request, reply].flatMap(withEscapesUndone);
	if (plain.some((text) => text.search(DETECTOR_WORDS) >= 0)) {
		return { ok: false, cause: "state word" };
	}
	const excerpt = [
		EXCERPT_OPEN,
		"[request]",
		request,
		"[final reply]",
		reply,
		EXCERPT_CLOSE,
	].join("\n");
	return excerpt.length > MAX_EXCERPT_CHARS
		? { ok: false, cause: "length" }
		: { ok: true, excerpt };
}
