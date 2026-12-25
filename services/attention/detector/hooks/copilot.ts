import type { AgentSignal } from "../types.js";

// GitHub Copilot CLI hooks (`copilot help hooks`): a hook command reads one
// JSON object on stdin. Under the camelCase event names the payload does NOT
// carry the event name (only permissionRequest has `hookName`, and
// notification has `hook_event_name`), so the event is recognized by its
// fields, as captured on Copilot CLI 1.0.118–1.0.128:
//   sessionStart         { sessionId, timestamp, cwd, source, initialPrompt? }
//   userPromptSubmitted  { …, prompt }
//   preToolUse           { …, toolCallId, toolName, toolArgs }
//   postToolUse          { …, toolCallId, toolName, toolArgs, toolResult }
//   permissionRequest    { hookName, …, toolName, toolInput, permissionSuggestions }
//   notification         { …, message, title, hook_event_name, notification_type }
//   agentStop            { …, transcriptPath, stopReason }
//   errorOccurred        { …, errorContext, recoverable, error: { message, name } }
//   sessionEnd           { …, reason }
// A wrapper may also pass the name explicitly as `event`.
type Payload = Record<string, unknown>;

function eventName(p: Payload): string | null {
	for (const key of ["event", "hookName", "hook_event_name"]) {
		const v = p[key];
		if (typeof v === "string" && v !== "") {
			return v[0].toLowerCase() + v.slice(1);
		}
	}
	if ("stopReason" in p) return "agentStop";
	if ("error" in p && "errorContext" in p) return "errorOccurred";
	if ("toolName" in p && "toolResult" in p) return "postToolUse";
	if ("toolName" in p && "toolInput" in p) return "permissionRequest";
	if ("toolName" in p && "toolArgs" in p) return "preToolUse";
	if ("notification_type" in p) return "notification";
	if ("source" in p) return "sessionStart";
	if ("prompt" in p) return "userPromptSubmitted";
	if ("reason" in p) return "sessionEnd";
	return null;
}

function errorMessage(p: Payload): string | null {
	const error = p.error as { message?: unknown; name?: unknown } | undefined;
	if (typeof error?.message !== "string") return null;
	// The message is often the provider's JSON error body.
	try {
		const inner = JSON.parse(error.message) as { message?: unknown };
		if (typeof inner.message === "string") return inner.message;
	} catch {
		// plain text
	}
	return error.message;
}

export function normalizeCopilotHook(
	payload: unknown,
	at: number,
): AgentSignal | null {
	if (!payload || typeof payload !== "object") return null;
	const p = payload as Payload;
	const signal = (
		kind: AgentSignal["kind"],
		detail: string | null = null,
	): AgentSignal => ({
		source: "hook",
		kind,
		at,
		detail,
	});
	const tool = typeof p.toolName === "string" ? p.toolName : null;
	switch (eventName(p)) {
		case "sessionStart":
			return signal("session-start");
		case "userPromptSubmitted":
		case "userPromptSubmit":
			return signal("turn-start");
		case "preToolUse":
			return signal("tool-start", tool);
		case "postToolUse":
		case "postToolUseFailure":
			return signal("tool-end", tool);
		case "permissionRequest": {
			const input = p.toolInput as { command?: unknown } | undefined;
			const command = typeof input?.command === "string" ? input.command : null;
			return signal(
				"needs-input",
				command ? `${tool ?? "tool"}: ${command}` : tool,
			);
		}
		case "notification":
			if (p.notification_type !== "permission_prompt") return null;
			return signal(
				"needs-input",
				typeof p.message === "string" ? p.message : null,
			);
		case "agentStop":
		case "stop":
			return signal("turn-end");
		case "errorOccurred":
			// Copilot flags model-call errors `recoverable: true` both when it
			// is about to retry (429) and when the turn then dies (403), and
			// fires no agentStop in the second case. Only an error it calls
			// unrecoverable is a failure; the rest is left to the screen
			// ("✗ 403 …" above the idle prompt).
			return p.recoverable === false ? signal("error", errorMessage(p)) : null;
		case "sessionEnd":
			return signal("session-end");
		default:
			return null;
	}
}
