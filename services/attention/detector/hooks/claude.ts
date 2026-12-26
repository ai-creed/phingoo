import type { AgentSignal, AgentSignalKind } from "../types.js";

// Claude Code's hook payloads -> AgentSignal. Observed on real sessions of
// Claude Code 2.1.118, 2.1.217, 2.1.301 and 2.1.352 (payloads cut from the
// benchmark corpus live under tests/fixtures/attention/claude/hooks.json).
//
// Every hook command gets one JSON object on stdin with `hook_event_name`,
// `session_id`, `transcript_path`, `cwd` and, inside a turn,
// `permission_mode`. What the recordings show about timing:
//
// - PermissionRequest fires as the dialog is raised (tens of ms after
//   PreToolUse) for Bash/Edit/Write permissions, AskUserQuestion forms and
//   ExitPlanMode plan approvals alike. It is THE "needs you" signal.
// - Notification(permission_prompt) repeats it about 6 s later and only if
//   the dialog is still open; Notification(idle_prompt) fires after about
//   60 s at the input box and means the turn is over, not that Claude waits
//   on a decision.
// - Stop ends a turn; StopFailure ends it on an API error (`error` names it).
// - NO hook fires when the user rejects a dialog with Esc or interrupts a
//   running turn with Esc. Hooks alone leave such a session on its last
//   state until idle_prompt (mapped to turn-end below) or the next prompt;
//   the rendered screen is what catches it at once.
// - SubagentStop also fires for Claude's own background prompt-suggestion
//   agent a moment AFTER Stop, so it must never count as activity.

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

/** `Bash: npm test`, `Edit: src/a.ts`, or just the tool name. */
function toolDetail(p: Record<string, unknown>): string | null {
	const tool = clip(p.tool_name, 60);
	if (!tool) return null;
	const input = record(p.tool_input);
	const what = clip(input?.command ?? input?.file_path ?? input?.path, 120);
	return what ? `${tool}: ${what}` : tool;
}

/** What the user is being asked, for the notification text. */
function permissionDetail(p: Record<string, unknown>): string {
	const input = record(p.tool_input);
	if (p.tool_name === "AskUserQuestion") {
		const questions = input?.questions;
		const first = Array.isArray(questions) ? record(questions[0]) : null;
		return clip(first?.question) ?? "Claude has a question";
	}
	if (p.tool_name === "ExitPlanMode") return "Plan ready for approval";
	const detail = toolDetail(p);
	return detail ? `Permission needed: ${detail}` : "Permission needed";
}

/**
 * Map one raw Claude Code hook payload to an AgentSignal. Returns null for
 * payloads that say nothing about the run state.
 */
export function normalizeClaudeHook(
	payload: unknown,
	at: number,
): AgentSignal | null {
	const p = record(payload);
	if (!p) return null;
	switch (p.hook_event_name) {
		case "SessionStart": {
			// On Claude Code this hook fires when the idle prompt is up
			// (startup, --resume, /clear), so it is reported as the end of a
			// turn: the detector deliberately gives the generic
			// `session-start` no state because other CLIs fire theirs before
			// onboarding. After a compaction (`compact`) the surrounding turn
			// may still be running, so that one stays stateless.
			const source = clip(p.source, 40);
			return source === "compact"
				? signal("session-start", at, source)
				: signal("turn-end", at, null);
		}
		case "UserPromptSubmit":
			return signal("turn-start", at);
		case "PreToolUse":
			// A tool call made by a subagent (`agent_id` set) says nothing
			// about the main turn: Claude Code's own prompt-suggestion agent
			// calls tools AFTER the Stop hook, which would otherwise leave
			// the session "working" forever. (A subagent's permission request
			// and tool result are still reported, below.)
			if (typeof p.agent_id === "string" && p.agent_id !== "") return null;
			return signal("tool-start", at, toolDetail(p));
		case "SubagentStart":
			return signal("tool-start", at, toolDetail(p));
		case "PostToolUse":
		case "PostToolUseFailure":
			return signal("tool-end", at, toolDetail(p));
		case "PermissionRequest":
		case "Elicitation":
			return signal("needs-input", at, permissionDetail(p));
		case "ElicitationResult":
			return signal("tool-end", at);
		case "Notification": {
			const type = clip(p.notification_type, 60);
			const message = clip(p.message);
			if (type === "permission_prompt" || type === "elicitation_dialog") {
				return signal("needs-input", at, message);
			}
			if (type === "idle_prompt") {
				// A minute at the input box. Usually Stop said so already; after
				// an Esc (no hook) this is the first sign the turn is over.
				return signal("turn-end", at, null);
			}
			if (type) return null; // auth_success and other FYI types
			// Versions before `notification_type` carry only the sentence.
			// Seen: "Claude needs your permission to use Bash", "Claude Code
			// needs your approval for the plan", "Claude Code needs your
			// attention" (question forms).
			if (
				message &&
				/needs your (?:permission|approval|attention)/i.test(message)
			) {
				return signal("needs-input", at, message);
			}
			if (message && /waiting for your input/i.test(message)) {
				return signal("turn-end", at, null);
			}
			return null;
		}
		case "PreCompact":
			return signal("tool-start", at, "Compacting conversation");
		case "PostCompact":
			// A manual /compact is a turn of its own; an automatic one happens
			// inside a turn that goes on.
			return p.trigger === "manual"
				? signal("turn-end", at, "Conversation compacted")
				: signal("tool-end", at, "Conversation compacted");
		case "Stop":
			return signal("turn-end", at, clip(p.last_assistant_message));
		case "StopFailure":
			return signal(
				"error",
				at,
				clip(p.last_assistant_message) ?? clip(p.error) ?? "API error",
			);
		case "SessionEnd":
			return signal("session-end", at, clip(p.reason, 40));
		default:
			// SubagentStop (also the prompt-suggestion agent after Stop),
			// PostToolBatch, PermissionDenied (the turn goes on),
			// TaskCreated/Completed, InstructionsLoaded, ConfigChange, ...
			return null;
	}
}
