import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeQwenHook } from "../../../../services/attention/detector/hooks/qwen";

type Case = { case: string; cliVersion: string; payload: unknown };

// Raw hook payloads cut from corpus recordings of the real Qwen Code CLI.
const CASES: Case[] = readFileSync(
	path.join(__dirname, "../../../fixtures/attention/qwen/hooks.jsonl"),
	"utf8",
)
	.split("\n")
	.filter(Boolean)
	.map((line) => JSON.parse(line) as Case);

const payload = (name: string) => {
	const hit = CASES.find((c) => c.case === name);
	if (!hit) throw new Error(`no fixture for ${name}`);
	return hit.payload;
};

describe("normalizeQwenHook", () => {
	it("maps every recorded hook event onto the signal vocabulary", () => {
		const kinds = Object.fromEntries(
			CASES.map((c) => [c.case, normalizeQwenHook(c.payload, 5)?.kind ?? null]),
		);
		expect(kinds).toMatchObject({
			SessionStart: "session-start",
			SessionEnd: "session-end",
			UserPromptSubmit: "turn-start",
			"PreToolUse:run_shell_command": "tool-start",
			"PostToolUse:run_shell_command": "tool-end",
			"PostToolUseFailure:run_shell_command": "tool-end",
			"PermissionRequest:run_shell_command": "needs-input",
			"Notification:permission_prompt": "needs-input",
			Stop: "turn-end",
			StopFailure: "error",
		});
	});

	it("does not treat the idle notification as a turn end", () => {
		// It also fires between a model reply and its tool call.
		expect(
			normalizeQwenHook(payload("Notification:idle_prompt"), 0),
		).toBeNull();
	});

	it("carries the API error of a failed turn", () => {
		const s = normalizeQwenHook(payload("StopFailure"), 9);
		expect(s).toEqual({
			source: "hook",
			kind: "error",
			at: 9,
			detail: "400 Request contains an invalid argument.",
		});
	});

	it("names the tool waiting for permission", () => {
		const s = normalizeQwenHook(
			payload("PermissionRequest:run_shell_command"),
			0,
		);
		expect(s?.detail).toMatch(/^run_shell_command: \S/);
	});

	it("ignores junk", () => {
		expect(normalizeQwenHook(null, 0)).toBeNull();
		expect(normalizeQwenHook({ hook_event_name: "PreCompact" }, 0)).toBeNull();
		expect(normalizeQwenHook({}, 0)).toBeNull();
	});
});
