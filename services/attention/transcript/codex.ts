import type { AgentSignal, AgentSignalKind } from "../detector/types.js";
import { clip, type TranscriptEntry, type TranscriptParser } from "./types.js";

// Codex rollouts: `~/.codex/sessions/YYYY/MM/DD/rollout-<ts>-<thread>.jsonl`,
// one `{timestamp, type, payload}` object per line. Shapes are taken from
// real codex-cli 0.180.0 rollouts (fixture:
// tests/fixtures/attention/transcript/codex-0.180.0-scripted-session.jsonl)
// and from which events Codex persists at all (codex-rs/rollout/src/policy.rs).
//
// KNOWN LIMIT: Codex does not persist its approval requests
// (ExecApprovalRequest, ApplyPatchApprovalRequest, RequestPermissions,
// RequestUserInput are transient events), nor its Error events. A rollout
// therefore shows a command awaiting approval as a tool call with no output
// yet — indistinguishable from a running command. Only the PermissionRequest
// hook and the rendered screen see the prompt while it is open.

const TOOL_CALLS = new Set([
	"function_call",
	"custom_tool_call",
	"local_shell_call",
	"web_search_call",
	"tool_search_call",
]);
const TOOL_OUTPUTS = new Set([
	"function_call_output",
	"custom_tool_call_output",
	"tool_search_output",
]);
// Tool calls that are a question to the user (persisted like any tool call).
const ASKING_TOOLS = new Set(["request_user_input"]);

function made(
	kind: AgentSignalKind,
	at: number,
	detail: string | null = null,
): TranscriptEntry {
	const signal: AgentSignal = { source: "transcript", kind, at, detail };
	return { signal, sessionId: null, cwd: null };
}

export function keepCodexRolloutLine(line: string): boolean {
	return (
		line.includes('"event_msg"') ||
		line.includes('"response_item"') ||
		line.includes('"session_meta"') ||
		line.includes('"turn_context"')
	);
}

export function parseCodexRolloutLine(line: string): TranscriptEntry | null {
	if (!keepCodexRolloutLine(line)) return null;
	let o: Record<string, unknown>;
	try {
		o = JSON.parse(line) as Record<string, unknown>;
	} catch {
		return null;
	}
	if (!o || typeof o !== "object") return null;
	const p =
		o.payload && typeof o.payload === "object"
			? (o.payload as Record<string, unknown>)
			: null;
	if (!p) return null;
	const at = typeof o.timestamp === "string" ? Date.parse(o.timestamp) : NaN;
	if (!Number.isFinite(at)) return null;
	const cwd = typeof p.cwd === "string" ? p.cwd : null;

	if (o.type === "session_meta") {
		return {
			...made("session-start", at),
			sessionId: typeof p.id === "string" ? p.id : null,
			cwd,
		};
	}
	if (o.type === "turn_context") {
		return cwd ? { signal: null, sessionId: null, cwd } : null;
	}
	if (o.type === "event_msg") {
		switch (p.type) {
			case "task_started":
			case "turn_started":
			case "user_message":
				return made("turn-start", at);
			case "task_complete":
			case "turn_complete": {
				const error =
					p.error && typeof p.error === "object"
						? (p.error as Record<string, unknown>)
						: null;
				return error
					? made("error", at, clip(error.message))
					: made("turn-end", at, clip(p.last_agent_message));
			}
			case "turn_aborted":
				return made("turn-end", at, clip(p.reason, 80));
			default:
				return null;
		}
	}
	if (o.type === "response_item") {
		const type = typeof p.type === "string" ? p.type : "";
		if (TOOL_CALLS.has(type)) {
			const name = typeof p.name === "string" ? p.name : null;
			return name && ASKING_TOOLS.has(name)
				? made("needs-input", at, name)
				: made("tool-start", at, name);
		}
		if (TOOL_OUTPUTS.has(type)) return made("tool-end", at);
	}
	return null;
}

export const codexTranscriptParser: TranscriptParser = {
	keep: keepCodexRolloutLine,
	parse: parseCodexRolloutLine,
};
