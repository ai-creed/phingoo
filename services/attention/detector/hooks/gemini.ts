import type { AgentSignal, AgentSignalKind } from "../types.js";

// Gemini CLI's own zero-token signals, as observed from @google/gemini-cli
// 0.54.4, 0.62.0 and 0.70.0 (payloads cut from real runs live under
// tests/fixtures/attention/gemini/).
//
// 1. Hooks (`~/.gemini/settings.json` → `hooks`, enabled by
//    `hooksConfig.enabled`). Each hook command gets one JSON object on stdin
//    with `hook_event_name`, `session_id`, `transcript_path`, `cwd`,
//    `timestamp`. Events seen in the order of one turn:
//      SessionStart  { source: "startup" | "resume" | "clear" }
//      BeforeAgent   { prompt }                    the user submitted a prompt
//      BeforeTool    { tool_name, tool_input }     fires BEFORE the approval
//      Notification  { notification_type: "ToolPermission", message, details }
//                                                  the approval dialog is up
//      AfterTool     { tool_name, tool_input, tool_response }
//      AfterAgent    { prompt, prompt_response, stop_hook_active }
//      SessionEnd    { reason: "exit" | … }        (fires twice on exit)
//    BeforeModel / AfterModel / BeforeToolSelection / PreCompress also exist
//    but carry the whole request and are not needed for the run state.
// 2. The terminal title (OSC 0), on by default: "◇  Ready (<folder>)",
//    "✦  Working… (<folder>)", "✋  Action Required (<folder>)". The screen
//    adapter reads it (`adapters/gemini.ts`).
//
// What the hooks do NOT tell:
// - An approved tool: nothing fires between the approval and AfterTool, so a
//   long command looks like "needs input" until it ends. The screen covers it.
// - Esc-cancel: no AfterAgent fires for a cancelled turn.
// - A failed turn: AfterAgent fires as for a good one, with
//   `prompt_response: "[no response text]"`. The API-error line is on screen.
// - The quota dialog ("Usage limit reached … Keep trying / Stop") and the
//   folder-trust and sign-in dialogs: no Notification fires for them.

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

/** `run_shell_command: npm test` for a tool hook; null when there is no tool. */
function toolDetail(p: Record<string, unknown>): string | null {
	const tool = clip(p.tool_name, 60);
	if (!tool) return null;
	const input = record(p.tool_input);
	const target = clip(
		input?.command ?? input?.file_path ?? input?.absolute_path ?? input?.path,
		120,
	);
	return target ? `${tool}: ${target}` : tool;
}

const NO_RESPONSE = "[no response text]";

/** Map one raw Gemini CLI hook payload onto the detector's signal vocabulary. */
export function normalizeGeminiHook(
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
		case "BeforeAgent":
			return signal("turn-start", at, clip(p.prompt));
		case "AfterAgent": {
			const response = clip(p.prompt_response);
			return signal("turn-end", at, response === NO_RESPONSE ? null : response);
		}
		case "BeforeTool":
			return signal("tool-start", at, toolDetail(p));
		case "AfterTool":
			return signal("tool-end", at, toolDetail(p));
		case "Notification": {
			if (p.notification_type !== "ToolPermission") return null;
			const details = record(p.details);
			return signal(
				"needs-input",
				at,
				clip(details?.title) ?? clip(p.message) ?? "Tool permission",
			);
		}
		default:
			// BeforeModel, AfterModel, BeforeToolSelection, PreCompress.
			return null;
	}
}
