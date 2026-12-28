// What a labeller may see of an example: its own request and final reply,
// without the agent's status reports or our detector's words.
import { STATUS_TOOL } from "../../../services/attention/transcript/types.js";
import type { HistoricalExample } from "./history.js";

export const EXCERPT_OPEN = "<<<EXCERPT-DATA";
export const EXCERPT_CLOSE = "EXCERPT-DATA>>>";
export const MAX_EXCERPT_CHARS = 60_000;

/** A fenced block, or to the end of the text if it never closes. */
const FENCED =
	/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*\1[ \t]*$|(?![\s\S]))/gm;
/** An object with no object inside it. */
const OBJECT = /\{[^{}]*\}/g;
const STATE_PAIR =
	/\\?["']state\\?["']\s*:\s*\\?["']|\bstate\s*:\s*["'](?:active|waiting|ready|failed)["']/;
const STATUS_MENTION = new RegExp(`${STATUS_TOOL}|session[\\s_-]*status`, "i");
const SENTENCE_END = /(?<=[.!?])(?=\s)/;
const DETECTOR_WORDS =
	/\b(?:intent\.[a-z-]+|claude\.(?:api-error|background-agent|dialog|exited|idle-prompt|permission-behind-popup|popup|press-enter|spinner-behind-popup|spinner|unidentified-dialog|user-menu)|codex\.(?:approval|config-error|error-cell|exited|footer-interrupt|idle-composer|prompt-pending|question|reconnecting|startup-dialog|status-line-truncated|status-line|title-spinner|unread-dialog|user-menu|waiting-for-startup)|terminal\.exit|(?:explicit|conversational)[-_ ]waiting)\b|\bverdict\s*[=:]\s*[a-z-]+/gi;

const traced = (text: string) =>
	STATE_PAIR.test(text) || text.toLowerCase().includes(STATUS_TOOL);

const dropTraced = (match: string) => (traced(match) ? "" : match);

function clean(text: string): string {
	return text
		.replace(FENCED, dropTraced)
		.replace(OBJECT, (match) => (STATE_PAIR.test(match) ? "" : match))
		.split("\n")
		.flatMap((line) => {
			if (!STATUS_MENTION.test(line)) return [line];
			const kept = line
				.split(SENTENCE_END)
				.filter((sentence) => !STATUS_MENTION.test(sentence))
				.join("")
				.trim();
			return kept ? [kept] : [];
		})
		.join("\n")
		.replace(DETECTOR_WORDS, "")
		.trim();
}

export function blindExcerpt(
	e: HistoricalExample,
): { ok: true; excerpt: string } | { ok: false } {
	const [request, reply] = [clean(e.request), clean(e.reply)];
	const unsafe = [request, reply].some(
		(text) =>
			text === "" ||
			traced(text) ||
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
