import type { AgentSignal, AgentSignalKind } from "./detector/types.js";

// Raw hook payload -> AgentSignal, per CLI.
//
// The per-CLI normalizers under `detector/hooks/<cli>.ts` (owned by the
// benchmark group, proven against recordings) take precedence wherever they
// exist: pass them to the receiver as `normalizers`. The functions here are
// the built-in floor so the receiver, the external-session watcher and the
// standalone notifier work for every CLI the installer supports.

export type HookNormalizer = (
	payload: unknown,
	at: number,
) => AgentSignal | null;

function obj(v: unknown): Record<string, unknown> | null {
	return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
}

function text(v: unknown, max = 240): string | null {
	if (typeof v !== "string") return null;
	const t = v.replace(/\s+/g, " ").trim();
	if (t === "") return null;
	return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function signal(
	kind: AgentSignalKind,
	at: number,
	detail: string | null = null,
): AgentSignal {
	return { source: "hook", kind, at, detail };
}

// Tools whose whole purpose is to put a question in front of the user: the
// dialog is on screen from PreToolUse until the answer.
const ASKING_TOOLS = new Set(["AskUserQuestion", "ExitPlanMode", "ask_user"]);

/**
 * Claude Code's hook vocabulary, which Codex lifecycle hooks and Qwen Code
 * adopted with the same event and field names.
 */
export const normalizeClaudeStyleHook: HookNormalizer = (payload, at) => {
	const p = obj(payload);
	if (!p) return null;
	const tool = text(p.tool_name, 80);
	switch (p.hook_event_name) {
		case "SessionStart":
			return signal("session-start", at);
		case "UserPromptSubmit":
			return signal("turn-start", at);
		case "PreToolUse":
			return tool && ASKING_TOOLS.has(tool)
				? signal("needs-input", at, tool)
				: signal("tool-start", at, tool);
		case "PostToolUse":
		case "PostToolUseFailure":
			return signal("tool-end", at, tool);
		case "PermissionRequest":
			return signal(
				"needs-input",
				at,
				tool ? `Permission needed: ${tool}` : "Permission needed",
			);
		case "Notification": {
			const type =
				typeof p.notification_type === "string" ? p.notification_type : "";
			const message = text(p.message);
			if (type === "permission_prompt" || type === "elicitation_dialog") {
				return signal("needs-input", at, message);
			}
			// "idle_prompt" is the agent sitting at its input box after a turn:
			// that is `done`, which Stop already reported. Other types are FYI.
			if (type !== "") return null;
			// Versions that predate `notification_type` only carry the sentence.
			return message && /permission|approv|confirm/i.test(message)
				? signal("needs-input", at, message)
				: null;
		}
		case "Stop":
			return signal("turn-end", at, text(p.last_assistant_message));
		case "StopFailure":
			return signal("error", at, text(p.error) ?? text(p.error_type));
		case "SessionEnd":
			return signal("session-end", at, text(p.reason, 80));
		default:
			// SubagentStop, PreCompact, …: the main turn goes on.
			return null;
	}
};

/** Codex: the legacy `notify` JSON, or a lifecycle hook (Claude-style). */
export const normalizeCodexHookBuiltin: HookNormalizer = (payload, at) => {
	const p = obj(payload);
	if (!p) return null;
	if (p.type === "agent-turn-complete") {
		return signal("turn-end", at, text(p["last-assistant-message"]));
	}
	return normalizeClaudeStyleHook(payload, at);
};

export const normalizeGeminiHookBuiltin: HookNormalizer = (payload, at) => {
	const p = obj(payload);
	if (!p) return null;
	const tool = text(p.tool_name, 80);
	switch (p.hook_event_name) {
		case "SessionStart":
			return signal("session-start", at);
		case "BeforeAgent":
			return signal("turn-start", at);
		case "BeforeTool":
			return signal("tool-start", at, tool);
		case "AfterTool":
			return signal("tool-end", at, tool);
		case "Notification":
			return p.notification_type === "ToolPermission"
				? signal("needs-input", at, text(p.message))
				: null;
		case "AfterAgent":
			return signal("turn-end", at, text(p.prompt_response));
		case "SessionEnd":
			return signal("session-end", at, text(p.reason, 80));
		default:
			return null;
	}
};

/** opencode bus events, as the Phingoo opencode plugin spools them. */
export const normalizeOpencodeHookBuiltin: HookNormalizer = (payload, at) => {
	const p = obj(payload);
	if (!p) return null;
	const props = obj(p.properties) ?? {};
	switch (p.type) {
		case "session.created":
			return signal("session-start", at);
		case "session.status": {
			const status = obj(props.status)?.type;
			if (status === "busy") return signal("turn-start", at);
			if (status === "idle") return signal("turn-end", at);
			return null;
		}
		case "session.idle":
			return signal("turn-end", at);
		case "permission.asked":
		case "permission.updated":
			return signal(
				"needs-input",
				at,
				text(props.permission, 80) ?? text(props.title, 80),
			);
		case "question.asked":
			return signal("needs-input", at, "Question");
		case "permission.replied":
		case "question.replied":
		case "question.rejected":
			return signal("tool-end", at);
		case "session.error": {
			const error = obj(props.error);
			// The user pressing Esc is not a failure.
			if (error?.name === "MessageAbortedError") return signal("turn-end", at);
			return signal(
				"error",
				at,
				text(obj(error?.data)?.message) ?? text(error?.name, 80),
			);
		}
		case "session.deleted":
			return signal("session-end", at);
		default:
			return null;
	}
};

export const BUILTIN_HOOK_NORMALIZERS: Readonly<
	Record<string, HookNormalizer>
> = {
	claude: normalizeClaudeStyleHook,
	qwen: normalizeClaudeStyleHook,
	codex: normalizeCodexHookBuiltin,
	gemini: normalizeGeminiHookBuiltin,
	opencode: normalizeOpencodeHookBuiltin,
};

export function normalizeHook(
	cli: string,
	payload: unknown,
	at: number,
	overrides?: Readonly<Record<string, HookNormalizer>>,
): AgentSignal | null {
	const fn = overrides?.[cli] ?? BUILTIN_HOOK_NORMALIZERS[cli];
	if (!fn) return null;
	try {
		return fn(payload, at);
	} catch {
		return null;
	}
}
