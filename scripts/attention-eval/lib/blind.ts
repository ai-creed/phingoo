// What a labeller may see of an example: its own request and final reply,
// without the agent's status reports or our detector's words.
import type { HistoricalExample } from "./history.js";
import { withEscapesUndone } from "./json-in-text.js";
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

/** Whatever its value: a report can hold a state that no tool knows. */
const STATE_PAIR = /\\?["']state\\?["']\s*:\s*\\?["']/;
const STATE = new RegExp(
	`(?<!\\p{L})(?:${Object.keys(STATES)
		.map((state) => state.replace(/-|(?=[A-Z])/g, "[-_\\s]{0,3}"))
		.join("|")})(?!\\p{L})`,
	"giu",
);
/** Names of our fields, and other words for what one of them says. */
const FIELD = new RegExp(
	[
		...["state", "status", "verdict", "label", "candidate", "predict"],
		...["self[^a-z0-9]{0,8}report", "intent", "capabilit", "classif"],
		...["categor", "detect", "outcome", "forecast", "assess"],
		"(?<![a-z])turns?[^a-z0-9]{0,8}(?:(?:no|nr|number)[^a-z0-9]{0,4})?\\d",
		"(?<![a-z])this[^a-z0-9]{1,3}turn(?![a-z])",
	].join("|"),
	"i",
);
const LETTER = /\p{L}/u;
const POINTER = /[:=\u2190-\u21ff\u2794-\u27be\u27f0-\u27ff]|->/;
/** Before a line, a table cell or a sentence, and what points at a word. */
const START = new RegExp(
	`[\\n\\r\\t|\\u2500-\\u257f.!?;]| {2}|${POINTER.source}`,
);

/**
 * The text as it is read: letters without their styles and marks, nothing that
 * cannot be seen, and the words of a name apart.
 */
function asRead(text: string): string {
	return text
		.normalize("NFKD")
		.replace(/[\p{M}\p{Default_Ignorable_Code_Point}]/gu, "")
		.replace(/([\p{Ll}\p{N}])(?=\p{Lu})|(\p{Lu})(?=\p{Lu}\p{Ll})/gu, "$&_");
}

/** Whether a line, a table cell, a sentence or what a sign points at starts so. */
function startsWithState(text: string): boolean {
	return text.split(START).some((part) => {
		const word = part.search(LETTER);
		return word >= 0 && part.slice(word).search(STATE) === 0;
	});
}

/** Whether a colon, an equals sign or an arrow follows a state. */
function pointsFromState(text: string): boolean {
	const parts = text.split(POINTER);
	return parts.slice(0, -1).some((part) => {
		const last = [...part.matchAll(STATE)].at(-1);
		return last && !LETTER.test(part.slice(last.index + last[0].length));
	});
}

/** The status tool's name, or words built from it. */
const STATUS_MENTION = /session[\s_-]*status/i;
const DETECTOR_WORDS =
	/\b(?:intent\.[a-z-]+|claude\.(?:api-error|background-agent|dialog|exited|idle-prompt|permission-behind-popup|popup|press-enter|spinner-behind-popup|spinner|unidentified-dialog|user-menu)|codex\.(?:approval|config-error|error-cell|exited|footer-interrupt|idle-composer|prompt-pending|question|reconnecting|startup-dialog|status-line-truncated|status-line|title-spinner|unread-dialog|user-menu|waiting-for-startup)|conversation\.rebound|reply\.(?:api-error|completed)|terminal\.exit|tracking\.ended|turn-end\.unverified|(?:explicit|conversational)[-_ ]waiting)\b/i;
/** A line that would pass for the start of a part of the excerpt. */
const SECTION_LINE = /^[ \t]*\[(?:request|final reply)\][ \t]*$/im;
/** An `@` the CLI could read as a mention; one inside an address stays. */
const MENTION = /(?<![A-Za-z0-9])@(?=\S)|@(?![A-Za-z0-9\s])/g;

/**
 * Why nobody may be sent the texts. Nothing is cut out of a text instead: the cut
 * could take apart what tells that something around it gives the answer away.
 *
 * What our words mean where they stand, and how a state hangs together with them,
 * is not asked: there are more ways to write a prediction than can be listed.
 */
function causeIn(texts: readonly string[]): RefusalCause | null {
	const all = texts.flatMap(withEscapesUndone);
	const read = all.map(asRead);
	const any = (pattern: RegExp) =>
		[...all, ...read].some((text) => text.search(pattern) >= 0);
	if (any(STATUS_MENTION)) return "status mention";
	if (
		any(STATE_PAIR) ||
		any(DETECTOR_WORDS) ||
		(any(FIELD) && any(STATE)) ||
		read.some((text) => startsWithState(text) || pointsFromState(text))
	) {
		return "state word";
	}
	// The delimiters' own word could close the data block early.
	if (any(SECTION_LINE) || any(/^\s*$(?![^])|EXCERPT-DATA/)) return "other";
	return null;
}

export function blindExcerpt(
	e: HistoricalExample,
): { ok: true; excerpt: string } | { ok: false; cause: RefusalCause } {
	// Refused before any pattern runs over it.
	if (e.request.length + e.reply.length > MAX_EXCERPT_CHARS) {
		return { ok: false, cause: "length" };
	}
	if (isRecorded(e.request) || isRecorded(e.reply)) {
		return { ok: false, cause: "recording" };
	}
	const cause = causeIn([e.request, e.reply]);
	if (cause) return { ok: false, cause };
	const [request, reply] = [e.request, e.reply].map((text) =>
		text.replace(MENTION, "@ ").trim(),
	);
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
