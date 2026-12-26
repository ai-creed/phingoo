import type { AgentSignal, AgentSignalKind } from "../types.js";

// Qwen Code's own zero-token signals, as observed from @qwen-code/qwen-code
// 0.29.10 and 0.30.9 (payloads cut from real runs live under
// tests/fixtures/attention/qwen/).
//
// 1. Hooks (`~/.qwen/settings.json` → `hooks`, Claude-style event names).
//    One JSON object on stdin with `hook_event_name`, `session_id`,
//    `transcript_path`, `cwd`, `permission_mode`, and `prompt_id` in a turn:
//      SessionStart, UserPromptSubmit { prompt }, PreToolUse / PostToolUse /
//      PostToolUseFailure { tool_name, tool_input }, PermissionRequest
//      { tool_name } (the approval dialog is about to be shown), Notification
//      { notification_type: "permission_prompt" | "idle_prompt" }, Stop
//      { last_assistant_message }, StopFailure { error, error_details },
//      SessionEnd { reason }.
//    `Notification idle_prompt` is NOT a turn end: it also fires in the gap
//    between a model reply and its tool call, so it is dropped here.
// 2. The terminal: OSC 0/2 title "◐︎ Qwen - <folder>" (working),
//    "✳︎ Qwen - <folder>" (blocked), "Qwen - <folder>" (otherwise), and a
//    private OSC 7501 `state=idle|working|blocked:kind=permission|done|error`
//    with `:msg=<base64>`. Both flicker to idle/done for ~150 ms between a
//    reply and its tool call. The screen adapter reads the title.
//
// Not signalled by the hooks: Esc-cancel (no Stop fires) and the approval
// itself (nothing until PostToolUse, so a long approved command looks like
// "needs input" until it ends). The screen covers both.

function record(value: unknown): Record<string, unknown> | null {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function clip(value: unknown, max = 200): string | null {
	if (typeof value !== "string") return null;
	const line = value.replace(/\s+/g, " ").trim();
	if (!line) return null;
	return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function signal(
	kind: AgentSignalKind,
	at: number,
	detail: string | null = null,
): AgentSignal {
	return { source: "hook", kind, at, detail };
}

function toolDetail(p: Record<string, unknown>): string | null {
	const tool = clip(p.tool_name, 60);
	if (!tool) return null;
	const input = record(p.tool_input);
	const target = clip(input?.command ?? input?.file_path ?? input?.path, 120);
	return target ? `${tool}: ${target}` : tool;
}

/** Map one raw Qwen Code hook payload onto the detector's signal vocabulary. */
export function normalizeQwenHook(
	payload: unknown,
	at: number,
): AgentSignal | null {
	const p = record(payload);
	if (!p || typeof p.hook_event_name !== "string") return null;
	switch (p.hook_event_name) {
		case "SessionStart":
			return signal("session-start", at, clip(p.source, 40));
		case "SessionEnd":
			return signal("session-end", at, clip(p.reason, 40));
		case "UserPromptSubmit":
			return signal("turn-start", at, clip(p.prompt));
		case "PreToolUse":
			return signal("tool-start", at, toolDetail(p));
		case "PostToolUse":
		case "PostToolUseFailure":
			return signal("tool-end", at, toolDetail(p));
		case "PermissionRequest":
			return signal("needs-input", at, toolDetail(p) ?? "Permission needed");
		case "Notification":
			return p.notification_type === "permission_prompt"
				? signal("needs-input", at, clip(p.message) ?? "Permission needed")
				: null;
		case "Stop":
			return signal("turn-end", at, clip(p.last_assistant_message));
		case "StopFailure":
			return signal(
				"error",
				at,
				clip(p.error_details) ?? clip(p.error) ?? "Request failed",
			);
		default:
			return null;
	}
}
