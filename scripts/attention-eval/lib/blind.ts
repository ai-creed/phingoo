// What a labeller may see of an example: its own request and final reply,
// without the agent's status reports or our detector's words.
import type { HistoricalExample } from "./history.js";
import { jsonIn, withEscapesUndone } from "./json-in-text.js";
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
const ownField = (names: string) =>
	`(?:${names})(?:${GAP}(?:state|status|capability|value))?(?![a-z])`;
/** The fields that our own tools fill in; "candidates" is in too many replies. */
const RARE =
	"intents?|candidate|capabilit(?:y|ies)|self[\\s_-]*report(?:s|ed)?|predict(?:ions?|ed)";
/** Two more, which many a review and table has as well. */
const COMMON = "verdicts?|label(?:s|l?ed)?";
const inWords = (text: string) => text.replace(/([a-z])([A-Z])/g, "$1_$2");
/** The fields that give the answer away, each with the states it may hold. */
const ANSWERS = [
	{ field: ownField(`${RARE}|${COMMON}`), state: statePattern(ALL_STATES) },
	{
		field: "(?:state|status)(?![a-z])",
		// Agents end many a reply with "Status: done".
		state: statePattern(ALL_STATES.filter((state) => state !== "done")),
	},
].map(({ field, state }) => ({
	/** The state right after the field, however the two are punctuated. */
	near: new RegExp(
		`${field}(?:${GAP}${LINK}|[^a-z0-9\\s]{0,8}\\s*[:=]\\s*[^a-z0-9\\s]{0,8})(?:${state})(?![a-z])`,
		"i",
	),
	field: new RegExp(field, "i"),
	state: new RegExp(`^[^a-z0-9]*(?:${state})[^a-z0-9]*$`, "i"),
}));

/** Such a field as code, data, tables and markup name one. */
function asName(names: string): RegExp {
	const field = ownField(names);
	const forms = [
		`${field}(?:[\\w$.[\\]-]{0,40}["'\`*_)\\]]{0,4}|[^"'\`\\n]{0,40}["'\`])(?:\\s*[:=]|\\()`,
		`["'\`][\\w$./-]{0,40}${field}[\\w$./-]{0,40}["'\`]`,
		`[:=,({[]\\s*["'][^"'\\n]{0,30}${field}[^"'\\n]{0,30}["']`,
		`(?:^|[|│]) *[\\w *\`-]{0,40}${field}[\\w *\`-]{0,40}[|│]`,
		`[|│] *[\\w *\`-]{0,40}${field}[\\w *\`-]{0,40}\\r?$`,
		`(?:^|[,;\\t]) *[\\w-]{0,30}${field}[\\w-]{0,30} *[,;\\t]`,
		`[,;\\t] *[\\w-]{0,30}${field}[\\w-]{0,30} *\\r?$`,
		`</?[\\w:.-]{0,30}${field}|> *${field} *<`,
	];
	return new RegExp(forms.join("|"), "im");
}

/** A state that stands alone as a value: assigned, quoted, in a list or a cell. */
function asValue(states: string[]): RegExp {
	const state = statePattern(states);
	const forms = [
		`[:=]\\s*["'\`*_]{0,3}(?:${state})(?![\\w-])`,
		`(?:^(?:[ \\t]*[-*+])?|["'\`|│,;\\t[({>]) *["'\`*_]{0,3}(?:${state})["'\`*_]{0,3} *(?:["'\`|│,;:\\t\\])}<#]|//|\\r?$)`,
	];
	return new RegExp(forms.join("|"), "im");
}

const COMMON_STATES = ["none", "done"];
/**
 * A name and a value that are refused wherever the two stand in a text. How they
 * hang together is not asked: a text can be cut, quoted and laid out in more ways
 * than can be listed. Common names with common words are in too many replies, so
 * those count only if the name has a bracket or a block of lines behind it.
 */
const GIVEN_AWAY = [
	{ name: asName(RARE), value: asValue(ALL_STATES) },
	{
		name: asName(COMMON),
		value: asValue(ALL_STATES.filter((s) => !COMMON_STATES.includes(s))),
	},
	{
		name: new RegExp(
			`${ownField(COMMON)}[\\w$-]{0,40}["'\`]?\\s*[:=]\\s*(?:[[{(]|(?:#.*)?$)`,
			"im",
		),
		value: asValue(COMMON_STATES),
	},
];

/** Whether such a field is followed by a state or, in JSON, holds one at any depth. */
function namesState(text: string): boolean {
	const json = jsonIn(text);
	return ANSWERS.some(({ near, field, state }) => {
		if (near.test(text)) return true;
		const holding = new Set<unknown>();
		const holds = (value: unknown) =>
			holding.has(value) || (typeof value === "string" && state.test(value));
		return json.some((outer) =>
			Object.entries(outer).some(([name, value]) => {
				if (holds(value) || holds(name)) holding.add(outer);
				return holds(value) && field.test(inWords(name));
			}),
		);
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
	const words = all.map(inWords);
	const has = (pattern: RegExp) => words.some((text) => pattern.test(text));
	if (GIVEN_AWAY.some(({ name, value }) => has(name) && has(value))) {
		return "state word";
	}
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
