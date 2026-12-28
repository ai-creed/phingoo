// What a labeller may see of an example: its own request and final reply,
// without the agent's status reports or our detector's words.
import type { HistoricalExample } from "./history.js";

export const EXCERPT_OPEN = "<<<EXCERPT-DATA";
export const EXCERPT_CLOSE = "EXCERPT-DATA>>>";
export const MAX_EXCERPT_CHARS = 60_000;

const FENCE = /^[ \t]*(`{3,}|~{3,})/;
/** An object with no object inside it. */
const OBJECT = /\{[^{}]*\}/g;
const STATE_PAIR =
	/\\?["']state\\?["']\s*:\s*\\?["']|\bstate\s*:\s*["'](?:active|waiting|ready|failed)["']/;
/** A state named right after `state`, however the two are punctuated. */
const STATE_WORD =
	/state(?![a-z])[^a-z0-9]{0,24}(?:active|waiting|ready|failed)(?![a-z])/i;
/** The status tool's name, or words built from it. */
const STATUS_MENTION = /session[\s_-]*status/i;
const DETECTOR_WORDS =
	/\b(?:intent\.[a-z-]+|claude\.(?:api-error|background-agent|dialog|exited|idle-prompt|permission-behind-popup|popup|press-enter|spinner-behind-popup|spinner|unidentified-dialog|user-menu)|codex\.(?:approval|config-error|error-cell|exited|footer-interrupt|idle-composer|prompt-pending|question|reconnecting|startup-dialog|status-line-truncated|status-line|title-spinner|unread-dialog|user-menu|waiting-for-startup)|terminal\.exit|(?:explicit|conversational)[-_ ]waiting)\b|\bverdict\s*[=:]\s*[a-z-]+/gi;
/** A line that would pass for the start of a part of the excerpt. */
const SECTION_LINE = /^[ \t]*\[(?:request|final reply)\][ \t]*$/im;
/** An `@` the CLI could read as a mention; one inside an address stays. */
const MENTION = /(?<![A-Za-z0-9])@(?=\S)|@(?![A-Za-z0-9\s])/g;

const traced = (text: string) =>
	STATE_PAIR.test(text) || STATUS_MENTION.test(text);

/** Drops each fenced block that holds a trace, to the end if it never closes. */
function dropTracedBlocks(text: string): string {
	const lines = text.split("\n");
	const kept: string[] = [];
	for (let i = 0; i < lines.length; i++) {
		const mark = FENCE.exec(lines[i])?.[1];
		if (!mark) {
			kept.push(lines[i]);
			continue;
		}
		let end = i + 1;
		while (end < lines.length && lines[end].trim() !== mark) end++;
		const block = lines.slice(i, end + 1).join("\n");
		if (!traced(block)) kept.push(block);
		i = end;
	}
	return kept.join("\n");
}

/** Only whole blocks and our detector's own words are cut out. */
const clean = (text: string) =>
	dropTracedBlocks(text)
		.replace(OBJECT, (match) => (STATE_PAIR.test(match) ? "" : match))
		.replace(DETECTOR_WORDS, "")
		.replace(MENTION, "@ ")
		.trim();

export function blindExcerpt(
	e: HistoricalExample,
): { ok: true; excerpt: string } | { ok: false } {
	// Refused before any pattern runs over it.
	if (e.request.length + e.reply.length > MAX_EXCERPT_CHARS) {
		return { ok: false };
	}
	const [request, reply] = [clean(e.request), clean(e.reply)];
	const unsafe = [request, reply].some(
		(text) =>
			text === "" ||
			// What is left of a status report is not cut to pieces.
			traced(text) ||
			STATE_WORD.test(text) ||
			SECTION_LINE.test(text) ||
			// Text that could close the data block early.
			text.includes("EXCERPT-DATA"),
	);
	const excerpt = [
		EXCERPT_OPEN,
		"[request]",
		request,
		"[final reply]",
		reply,
		EXCERPT_CLOSE,
	].join("\n");
	return unsafe || excerpt.length > MAX_EXCERPT_CHARS
		? { ok: false }
		: { ok: true, excerpt };
}
