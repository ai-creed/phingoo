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

const FENCE = /^[ \t]*(`{3,}|~{3,})/;
const FENCE_MARK = /`{3}|~{3}/;
/** An object with no object inside it. */
const OBJECT = /\{[^{}]*\}/g;
const STATE_PAIR =
	/\\?["']state\\?["']\s*:\s*\\?["']|\bstate\s*:\s*["'](?:active|waiting|ready|failed)["']/;
const statePattern = (states: string[]) =>
	states.map((state) => state.replace(/-|(?=[A-Z])/g, "[-_ ]?")).join("|");
const ALL_STATES = Object.keys(STATES);
const GAP = "[^a-z0-9]{0,24}";
const LINK = `(?:(?:as|is|are|was|were|be|now|set|to)(?![a-z])${GAP}){0,3}`;
/** The fields that only our own tools fill in. */
const OWN_FIELD = `(?:verdict|intent|candidate|self[\\s_-]*report(?:s|ed)?|predict(?:ions?|ed)|label(?:s|l?ed)?|capability)(?:${GAP}(?:state|status|capability|value))?(?![a-z])`;
/** The fields that give the answer away, each with the states it may hold. */
const ANSWERS = [
	{ field: OWN_FIELD, state: statePattern(ALL_STATES) },
	{
		field: "(?:state|status)(?![a-z])",
		// Agents end many a reply with "Status: done".
		state: statePattern(ALL_STATES.filter((state) => state !== "done")),
	},
].map(({ field, state }) => ({
	/** The state right after the field, however the two are punctuated. */
	near: new RegExp(`${field}${GAP}${LINK}(?:${state})(?![a-z])`, "i"),
	field: new RegExp(field, "i"),
	state: new RegExp(`^[^a-z0-9]*(?:${state})[^a-z0-9]*$`, "i"),
}));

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
				const words = name.replace(/([a-z])([A-Z])/g, "$1_$2");
				return holds(value) && field.test(words);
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

const traced = (text: string) =>
	STATE_PAIR.test(text) || STATUS_MENTION.test(text);

/**
 * Drops each fenced block that holds a trace. Null if there is one and it is
 * not sure where every block ends, as the reply's own words could go with it.
 */
function dropTracedBlocks(text: string): string | null {
	const lines = text.split("\n");
	const kept: string[] = [];
	let cut = false;
	// A mark inside a line, as in a list, can open or close a block unseen here.
	let sure = !lines.some((line) => FENCE_MARK.test(line.replace(FENCE, "")));
	for (let i = 0; i < lines.length; i++) {
		const mark = FENCE.exec(lines[i])?.[1];
		if (!mark) {
			kept.push(lines[i]);
			continue;
		}
		// The first line that could be the closing one has to be exactly that.
		let end = i + 1;
		while (
			end < lines.length &&
			!FENCE.exec(lines[end])?.[1].startsWith(mark)
		) {
			end++;
		}
		sure &&= lines[end]?.trim() === mark;
		const block = lines.slice(i, end + 1).join("\n");
		if (traced(block)) cut = true;
		else kept.push(block);
		i = end;
	}
	return cut && !sure ? null : kept.join("\n");
}

function dropReports(text: string): string {
	const kept = dropTracedBlocks(text);
	// The trace still in it is what refuses it.
	if (kept === null) return text;
	return kept.replace(OBJECT, (match) => (STATE_PAIR.test(match) ? "" : match));
}

function dropDetectorWords(text: string): string {
	return text.replace(DETECTOR_WORDS, "").replace(MENTION, "@ ").trim();
}

/** What is left of a status report is not cut to pieces: it refuses the text. */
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
	const kept = [e.request, e.reply].map(dropReports);
	const [request, reply] = kept.map(dropDetectorWords);
	// Also as it was before our words were cut: a verdict could go with them.
	const cause = causeIn([...kept, request, reply]);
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
