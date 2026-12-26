import type { AgentSignal, AgentSignalKind } from "../detector/types.js";
import { clip, type TranscriptEntry, type TranscriptParser } from "./types.js";

// Claude Code session transcripts: `~/.claude/projects/<slug>/<session>.jsonl`.
// Shapes below are taken from real 2.1.x files (fixture:
// tests/fixtures/attention/transcript/claude-2.1.358-print-session.jsonl).
//
// KNOWN LIMIT: a permission prompt is not in the transcript while it is on
// screen. The assistant's `tool_use` line is written before the prompt, the
// `tool_result` only once the user answered — so from the transcript alone a
// tool waiting for approval looks exactly like a tool that is running.
// Hooks (PermissionRequest / Notification) and the rendered screen close that
// gap; the transcript cannot. The one exception is a tool whose purpose is to
// ask (AskUserQuestion, ExitPlanMode): its `tool_use` line IS the question.

const ASKING_TOOLS = new Set(["AskUserQuestion", "ExitPlanMode"]);
const TURN_ENDING_STOPS = new Set([
	"end_turn",
	"stop_sequence",
	"max_tokens",
	"refusal",
]);
const INTERRUPTED = "[Request interrupted by user";

type Block = { type?: unknown; name?: unknown; text?: unknown };

function entry(
	o: Record<string, unknown>,
	kind: AgentSignalKind,
	at: number,
	detail: string | null = null,
): TranscriptEntry {
	const signal: AgentSignal = { source: "transcript", kind, at, detail };
	return {
		signal,
		sessionId: typeof o.sessionId === "string" ? o.sessionId : null,
		cwd: typeof o.cwd === "string" ? o.cwd : null,
	};
}

function blocks(content: unknown): Block[] {
	return Array.isArray(content)
		? content.filter((b): b is Block => !!b && typeof b === "object")
		: [];
}

export function keepClaudeTranscriptLine(line: string): boolean {
	return line.includes('"type":"user"') || line.includes('"type":"assistant"');
}

export function parseClaudeTranscriptLine(
	line: string,
): TranscriptEntry | null {
	if (!keepClaudeTranscriptLine(line)) return null;
	let o: Record<string, unknown>;
	try {
		o = JSON.parse(line) as Record<string, unknown>;
	} catch {
		return null;
	}
	if (!o || typeof o !== "object") return null;
	// Sub-agent (sidechain) traffic and injected meta messages are not the
	// main conversation's turn.
	if (o.isSidechain === true || o.isMeta === true) return null;
	const at = typeof o.timestamp === "string" ? Date.parse(o.timestamp) : NaN;
	if (!Number.isFinite(at)) return null;
	const message =
		o.message && typeof o.message === "object"
			? (o.message as Record<string, unknown>)
			: null;
	if (!message) return null;

	if (o.type === "assistant") {
		const parts = blocks(message.content);
		const lastText = clip(
			parts
				.filter((b) => b.type === "text")
				.map((b) => (typeof b.text === "string" ? b.text : ""))
				.join(" "),
		);
		if (o.isApiErrorMessage === true) return entry(o, "error", at, lastText);
		const tool = parts.find((b) => b.type === "tool_use");
		if (tool) {
			const name = typeof tool.name === "string" ? tool.name : null;
			return name && ASKING_TOOLS.has(name)
				? entry(o, "needs-input", at, name)
				: entry(o, "tool-start", at, name);
		}
		if (
			typeof message.stop_reason === "string" &&
			TURN_ENDING_STOPS.has(message.stop_reason)
		) {
			return entry(o, "turn-end", at, lastText);
		}
		// Thinking / partial text blocks: the turn simply continues.
		return null;
	}

	if (o.type === "user") {
		const content = message.content;
		if (typeof content === "string") {
			return content.startsWith(INTERRUPTED)
				? entry(o, "turn-end", at, "Interrupted")
				: entry(o, "turn-start", at);
		}
		const parts = blocks(content);
		if (parts.length === 0) return null;
		const interrupted = parts.some(
			(b) =>
				b.type === "text" &&
				typeof b.text === "string" &&
				b.text.startsWith(INTERRUPTED),
		);
		if (interrupted) return entry(o, "turn-end", at, "Interrupted");
		if (parts.some((b) => b.type === "tool_result")) {
			return entry(o, "tool-end", at);
		}
		return entry(o, "turn-start", at);
	}
	return null;
}

export const claudeTranscriptParser: TranscriptParser = {
	keep: keepClaudeTranscriptLine,
	parse: parseClaudeTranscriptLine,
};
