// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HOOK_NORMALIZERS } from "../../../services/attention/hook-normalizer-registry";
import {
	BUILTIN_HOOK_NORMALIZERS,
	normalizeClaudeStyleHook,
	normalizeGeminiHookBuiltin,
	normalizeHook,
	normalizeOpencodeHookBuiltin,
} from "../../../services/attention/hook-normalizers";
import { parseSpoolLine } from "../../../services/attention/spool";

const FIXTURE = join(
	__dirname,
	"../../fixtures/attention/hooks/claude-2.1.358-print-session.spool.jsonl",
);

describe("built-in hook normalizers", () => {
	it("maps a real Claude Code session's hook payloads", () => {
		const kinds = readFileSync(FIXTURE, "utf8")
			.split("\n")
			.map(parseSpoolLine)
			.filter((e) => e !== null)
			.map((e) => normalizeClaudeStyleHook(e.payload, e.ts));
		expect(kinds.map((s) => s?.kind)).toEqual([
			"session-start",
			"turn-start",
			"tool-start",
			"tool-end",
			"turn-end",
			"session-end",
		]);
		expect(kinds[2]?.detail).toBe("Read");
		expect(kinds[4]).toMatchObject({ source: "hook", detail: "done" });
	});

	it("maps the notify payload a real Codex 0.180.0 wrote through the installed hook", () => {
		const [event] = readFileSync(
			join(
				__dirname,
				"../../fixtures/attention/hooks/codex-0.180.0-notify.spool.jsonl",
			),
			"utf8",
		)
			.split("\n")
			.map(parseSpoolLine)
			.filter((e) => e !== null);
		expect(event).toMatchObject({
			cli: "codex",
			event: "notify",
			truncated: false,
		});
		expect(event.sessionId).toMatch(/^01a2adfa-/);
		expect(normalizeHook("codex", event.payload, event.ts)).toMatchObject({
			source: "hook",
			kind: "turn-end",
			detail: "All done here.",
		});
	});

	it("Claude-style: what needs the user, and what does not", () => {
		const n = (p: Record<string, unknown>) =>
			normalizeClaudeStyleHook(p, 5)?.kind ?? null;
		expect(n({ hook_event_name: "PermissionRequest", tool_name: "Bash" })).toBe(
			"needs-input",
		);
		expect(
			n({
				hook_event_name: "Notification",
				notification_type: "permission_prompt",
				message: "Claude needs your permission to use Bash",
			}),
		).toBe("needs-input");
		expect(
			n({
				hook_event_name: "Notification",
				notification_type: "elicitation_dialog",
			}),
		).toBe("needs-input");
		// Sitting at the prompt after a turn is "done", not "waiting".
		expect(
			n({
				hook_event_name: "Notification",
				notification_type: "idle_prompt",
				message: "Claude is waiting for your input",
			}),
		).toBeNull();
		expect(
			n({ hook_event_name: "Notification", notification_type: "auth_success" }),
		).toBeNull();
		// Older payloads without notification_type.
		expect(
			n({
				hook_event_name: "Notification",
				message: "Claude needs your permission to use Write",
			}),
		).toBe("needs-input");
		expect(
			n({
				hook_event_name: "Notification",
				message: "Claude is waiting for your input",
			}),
		).toBeNull();
		expect(
			n({ hook_event_name: "PreToolUse", tool_name: "AskUserQuestion" }),
		).toBe("needs-input");
		expect(n({ hook_event_name: "PreToolUse", tool_name: "Bash" })).toBe(
			"tool-start",
		);
		expect(
			n({ hook_event_name: "PostToolUseFailure", tool_name: "Bash" }),
		).toBe("tool-end");
		expect(
			n({ hook_event_name: "StopFailure", error_type: "rate_limit" }),
		).toBe("error");
		expect(n({ hook_event_name: "SubagentStop" })).toBeNull();
		expect(n({ hook_event_name: "SomethingNew" })).toBeNull();
		expect(normalizeClaudeStyleHook("nope", 1)).toBeNull();
	});

	it("Codex: the legacy notify JSON (payload from codex-rs/hooks legacy_notify.rs) and lifecycle hooks", () => {
		const notify = {
			type: "agent-turn-complete",
			"thread-id": "b5f6c1c2-1111-2222-3333-444455556666",
			"turn-id": "12345",
			cwd: "/Users/example/project",
			client: "codex-tui",
			"input-messages": ["Rename `foo` to `bar` and update the callsites."],
			"last-assistant-message":
				"Rename complete and verified `cargo build` succeeds.",
		};
		const codex = HOOK_NORMALIZERS.codex;
		expect(BUILTIN_HOOK_NORMALIZERS.codex).toBe(codex);
		expect(codex(notify, 9)).toEqual({
			source: "hook",
			kind: "turn-end",
			at: 9,
			detail: "Rename complete and verified `cargo build` succeeds.",
		});
		expect(
			codex({ hook_event_name: "PermissionRequest", tool_name: "shell" }, 9)
				?.kind,
		).toBe("needs-input");
		// Codex also fires `notify` for its internal thread-title request, a
		// few milliseconds after the first prompt: not the end of the turn.
		// (Payload cut from a real codex-cli run.)
		const titleRequest = (
			JSON.parse(
				readFileSync(
					join(
						__dirname,
						"../../fixtures/attention/codex/hooks/notify-title-request.json",
					),
					"utf8",
				),
			) as { payload: Record<string, unknown> }
		).payload;
		expect(titleRequest.type).toBe("agent-turn-complete");
		expect(codex(titleRequest, 9)).toBeNull();
		expect(normalizeHook("codex", titleRequest, 9)).toBeNull();
		expect(
			normalizeHook("codex", titleRequest, 9, HOOK_NORMALIZERS),
		).toBeNull();
	});

	it("Gemini CLI events (names from the CLI's bundled hooks reference)", () => {
		const n = (p: Record<string, unknown>) =>
			normalizeGeminiHookBuiltin(p, 1)?.kind ?? null;
		expect(n({ hook_event_name: "BeforeAgent" })).toBe("turn-start");
		expect(n({ hook_event_name: "BeforeTool", tool_name: "write_file" })).toBe(
			"tool-start",
		);
		expect(n({ hook_event_name: "AfterTool" })).toBe("tool-end");
		expect(
			n({
				hook_event_name: "Notification",
				notification_type: "ToolPermission",
				message: "Allow write_file?",
			}),
		).toBe("needs-input");
		expect(n({ hook_event_name: "AfterAgent", prompt_response: "ok" })).toBe(
			"turn-end",
		);
		expect(n({ hook_event_name: "BeforeModel" })).toBeNull();
	});

	it("opencode bus events (types from @opencode-ai/sdk 1.19.6)", () => {
		const n = (type: string, properties: Record<string, unknown> = {}) =>
			normalizeOpencodeHookBuiltin({ type, properties }, 1)?.kind ?? null;
		expect(n("session.status", { status: { type: "busy" } })).toBe(
			"turn-start",
		);
		expect(n("session.status", { status: { type: "retry" } })).toBeNull();
		expect(n("session.idle")).toBe("turn-end");
		expect(n("permission.asked", { permission: "bash" })).toBe("needs-input");
		expect(n("question.asked")).toBe("needs-input");
		expect(n("permission.replied", { reply: "once" })).toBe("tool-end");
		expect(
			n("session.error", {
				error: { name: "ApiError", data: { message: "boom" } },
			}),
		).toBe("error");
		expect(n("session.error", { error: { name: "MessageAbortedError" } })).toBe(
			"turn-end",
		);
	});

	it("an injected normalizer wins; a throwing one yields no signal", () => {
		const custom = normalizeHook("claude", {}, 3, {
			claude: (_p, at) => ({ source: "hook", kind: "error", at, detail: "x" }),
		});
		expect(custom?.kind).toBe("error");
		expect(
			normalizeHook("claude", {}, 3, {
				claude: () => {
					throw new Error("bad");
				},
			}),
		).toBeNull();
		expect(
			normalizeHook("unknown-cli", { hook_event_name: "Stop" }, 3),
		).toBeNull();
	});
});
