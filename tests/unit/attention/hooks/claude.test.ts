import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeClaudeHook } from "../../../../services/attention/detector/hooks/claude";

// Payloads are real and unmodified: cut from recorded Claude Code sessions
// in the benchmark corpus by scripts/attention-bench/drivers/claude-fixtures.ts
// (one per hook event x subtype; `session` says where each came from).
type HookFixture = {
	name: string;
	cliVersion: string;
	session: string;
	truthAfter: string;
	payload: Record<string, unknown>;
};

const HOOKS = JSON.parse(
	readFileSync(
		path.resolve(__dirname, "../../../fixtures/attention/claude/hooks.json"),
		"utf8",
	),
) as HookFixture[];

function payload(name: string): Record<string, unknown> {
	const hit = HOOKS.find((h) => h.name === name);
	if (!hit) throw new Error(`no hook fixture named ${name}`);
	return hit.payload;
}

// Hook event (fixture-name prefix) -> the signal it must become.
const EXPECTED: [RegExp, string | null][] = [
	// Claude's prompt is up when SessionStart fires: reported as idle.
	[/^SessionStart-compact$/, "session-start"],
	[/^SessionStart-/, "turn-end"],
	[/^SessionEnd-/, "session-end"],
	[/^UserPromptSubmit$/, "turn-start"],
	[/^PreToolUse-/, "tool-start"],
	[/^SubagentStart/, "tool-start"],
	[/^PostToolUse(Failure)?-/, "tool-end"],
	[/^PermissionRequest-/, "needs-input"],
	[/^Notification-permission-prompt$/, "needs-input"],
	[/^Notification-elicitation-dialog$/, "needs-input"],
	[/^Notification-idle-prompt$/, "turn-end"],
	[/^Notification-/, null],
	[/^PreCompact-/, "tool-start"],
	[/^PostCompact-manual$/, "turn-end"],
	[/^PostCompact-/, "tool-end"],
	[/^Stop$/, "turn-end"],
	[/^StopFailure/, "error"],
	[
		/^(SubagentStop|PostToolBatch|PermissionDenied|TaskCreated|TaskCompleted|InstructionsLoaded|ConfigChange|CwdChanged|Setup|TeammateIdle|UserPromptExpansion)/,
		null,
	],
];

describe("normalizeClaudeHook on real payloads", () => {
	it("has the payloads the state machine depends on", () => {
		for (const name of [
			"UserPromptSubmit",
			"PermissionRequest-bash",
			"PermissionRequest-askuserquestion",
			"Notification-permission-prompt",
			"Notification-idle-prompt",
			"Stop",
			"SubagentStop",
		]) {
			expect(
				HOOKS.some((h) => h.name === name),
				name,
			).toBe(true);
		}
	});

	it.each(HOOKS.map((h) => [h.name, h] as const))("%s", (name, h) => {
		const rule = EXPECTED.find(([re]) => re.test(name));
		expect(rule, `no expectation covers ${name}`).toBeDefined();
		const signal = normalizeClaudeHook(h.payload, 1234);
		if (rule?.[1] === null) {
			expect(signal).toBeNull();
		} else {
			expect(signal).toMatchObject({
				source: "hook",
				kind: rule?.[1],
				at: 1234,
			});
		}
	});
});

describe("normalizeClaudeHook details", () => {
	it("a permission notification needs input; an idle notification does not", () => {
		expect(
			normalizeClaudeHook(payload("Notification-permission-prompt"), 1)?.kind,
		).toBe("needs-input");
		expect(
			normalizeClaudeHook(payload("Notification-idle-prompt"), 1)?.kind,
		).not.toBe("needs-input");
	});

	it("says what permission is asked for", () => {
		expect(
			normalizeClaudeHook(payload("PermissionRequest-bash"), 1)?.detail,
		).toMatch(/^Permission needed: Bash: \S/);
	});

	it("carries the question of an AskUserQuestion form", () => {
		const p = payload("PermissionRequest-askuserquestion");
		const asked = (p.tool_input as { questions: { question: string }[] })
			.questions[0].question;
		expect(normalizeClaudeHook(p, 1)?.detail).toBe(asked);
	});

	it("never treats the prompt-suggestion agent's SubagentStop as activity", () => {
		expect(normalizeClaudeHook(payload("SubagentStop"), 1)).toBeNull();
	});

	it("falls back on the sentence when a version sends no notification_type", () => {
		const { notification_type: _type, ...bare } = payload(
			"Notification-permission-prompt",
		);
		expect(normalizeClaudeHook(bare, 1)?.kind).toBe("needs-input");
		const { notification_type: _idle, ...idle } = payload(
			"Notification-idle-prompt",
		);
		expect(normalizeClaudeHook(idle, 1)?.kind).toBe("turn-end");
	});

	it("ignores a subagent's tool call (it can fire after the main turn stopped)", () => {
		const main = payload("PreToolUse-bash");
		expect(normalizeClaudeHook(main, 1)?.kind).toBe("tool-start");
		expect(
			normalizeClaudeHook({ ...main, agent_id: "a941a4757174a6a90" }, 1),
		).toBeNull();
		// A subagent's permission request still needs the user.
		expect(
			normalizeClaudeHook(
				{ ...payload("PermissionRequest-bash"), agent_id: "a941a4757174a6a90" },
				1,
			)?.kind,
		).toBe("needs-input");
	});

	it("ignores things that are not hook payloads", () => {
		expect(normalizeClaudeHook(null, 1)).toBeNull();
		expect(normalizeClaudeHook("Stop", 1)).toBeNull();
		expect(
			normalizeClaudeHook({ hook_event_name: "SomethingNew" }, 1),
		).toBeNull();
	});
});
