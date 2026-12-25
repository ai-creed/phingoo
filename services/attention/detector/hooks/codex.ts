import type { AgentSignal, AgentSignalKind } from "../types.js";

// Codex's own zero-token signals, as observed from codex-cli 0.150.0,
// 0.160.0, 0.172.0 and 0.180.0 (payloads cut from real runs live under
// tests/fixtures/attention/codex/hooks/).
//
// 1. Lifecycle hooks (`$CODEX_HOME/hooks.json`, Claude-style shape). Each
//    hook command gets one JSON object on stdin with `hook_event_name`,
//    `session_id`, `transcript_path`, `cwd`, `model`, `permission_mode`, and
//    from UserPromptSubmit on a `turn_id`. Events seen: SessionStart
//    (fires with the FIRST prompt, not when the TUI opens), UserPromptSubmit,
//    PreToolUse / PostToolUse (`tool_name`, `tool_input`, `tool_use_id`),
//    PermissionRequest (the approval dialog is about to be shown), Stop
//    (`last_assistant_message`). New or changed hooks do not run until the
//    user trusts them in the "Hooks need review" dialog.
// 2. The `notify` program (config.toml `notify = [argv…]`): one JSON
//    argument, `{"type":"agent-turn-complete","thread-id",…,"turn-id",
//    "cwd","client","input-messages":[…],"last-assistant-message"}`.
//    It ALSO fires for Codex's internal thread-title request (a separate
//    thread a few milliseconds after the first prompt), which is not the
//    end of the user's turn and is dropped here.
//
// Not signalled by either: an interrupted turn (Esc) and a model/API error.
// Neither Stop nor notify fires; the screen or the rollout must cover them.

const TITLE_REQUEST = /^Generate a concise, single-line task title\b/;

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

/** `Bash: npm install` for a tool hook; null when there is no tool. */
function toolDetail(p: Record<string, unknown>): string | null {
	const tool = clip(p.tool_name, 60);
	if (!tool) return null;
	const input = record(p.tool_input);
	const command = clip(input?.command ?? input?.cmd, 120);
	return command ? `${tool}: ${command}` : tool;
}

function isTitleRequest(p: Record<string, unknown>): boolean {
	const inputs = p["input-messages"];
	return (
		Array.isArray(inputs) &&
		typeof inputs[0] === "string" &&
		TITLE_REQUEST.test(inputs[0])
	);
}

/**
 * Map one raw Codex hook payload (lifecycle hook stdin JSON, or the `notify`
 * argument) to an AgentSignal. Returns null for payloads that say nothing
 * about the run state.
 */
export function normalizeCodexHook(
	payload: unknown,
	at: number,
): AgentSignal | null {
	const p = record(payload);
	if (!p) return null;

	if (typeof p.type === "string" && p.hook_event_name === undefined) {
		switch (p.type) {
			case "agent-turn-complete":
				return isTitleRequest(p)
					? null
					: signal("turn-end", at, clip(p["last-assistant-message"]));
			// Named in the binary's notification vocabulary; kept so a
			// version that sends it through `notify` is understood.
			case "approval-requested":
				return signal("needs-input", at, clip(p.command ?? p.message));
			default:
				return null;
		}
	}

	switch (p.hook_event_name) {
		case "SessionStart":
			return signal("session-start", at, clip(p.source, 40));
		case "UserPromptSubmit":
			return signal("turn-start", at);
		case "PreToolUse":
			return signal("tool-start", at, toolDetail(p));
		case "PostToolUse":
			return signal("tool-end", at, toolDetail(p));
		case "PermissionRequest": {
			const detail = toolDetail(p);
			return signal(
				"needs-input",
				at,
				detail ? `Permission needed: ${detail}` : "Permission needed",
			);
		}
		case "Stop":
			return signal("turn-end", at, clip(p.last_assistant_message));
		case "Interrupt":
			return signal("turn-end", at, "interrupted");
		case "SessionEnd":
			return signal("session-end", at, clip(p.reason, 40));
		default:
			// SubagentStart/Stop, PreCompact/PostCompact: the main turn goes on.
			return null;
	}
}

/**
 * Codex's own terminal state report. Since about 0.172 the TUI writes
 * `OSC 7501 ; state=<state>:app=codex[:kind=permission][:id=…] ST` to the
 * terminal whenever its state changes (seen: `working`, `blocked`, `done`,
 * `idle`, `error`, and `clear:id=…` when a start-up dialog closes). It needs
 * no configuration and no hook trust, so it also covers what hooks miss:
 * interrupted turns (`idle`), API errors (`error`) and start-up dialogs.
 *
 * `payload` is the OSC body after `7501;`, e.g. what xterm's
 * `parser.registerOscHandler(7501, …)` receives.
 */
export function parseCodexTerminalState(
	payload: string,
	at: number,
): AgentSignal | null {
	const fields = new Map<string, string>();
	for (const part of payload.split(":")) {
		const eq = part.indexOf("=");
		if (eq > 0) fields.set(part.slice(0, eq), part.slice(eq + 1));
	}
	if (fields.has("app") && fields.get("app") !== "codex") return null;
	switch (fields.get("state")) {
		case "working":
			return signal("turn-start", at);
		case "blocked":
			return signal(
				"needs-input",
				at,
				fields.get("id") ?? fields.get("kind") ?? null,
			);
		case "done":
			return signal("turn-end", at);
		case "idle":
			// At the composer with no finished turn: start-up, or after Esc.
			return signal("turn-end", at, "idle");
		case "error":
			return signal("error", at);
		default:
			// `clear` only closes a blocked item; the next state follows.
			return null;
	}
}
