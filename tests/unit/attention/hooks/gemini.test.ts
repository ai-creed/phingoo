import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeGeminiHook } from "../../../../services/attention/detector/hooks/gemini";

type Case = { case: string; cliVersion: string; payload: unknown };

// Raw hook payloads cut from corpus recordings of the real Gemini CLI.
const CASES: Case[] = readFileSync(
	path.join(__dirname, "../../../fixtures/attention/gemini/hooks.jsonl"),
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

describe("normalizeGeminiHook", () => {
	it("maps every recorded hook event onto the signal vocabulary", () => {
		const kinds = Object.fromEntries(
			CASES.map((c) => [c.case, normalizeGeminiHook(c.payload, 5)?.kind]),
		);
		expect(kinds).toMatchObject({
			SessionStart: "session-start",
			SessionEnd: "session-end",
			BeforeAgent: "turn-start",
			AfterAgent: "turn-end",
			"AfterAgent:no-response": "turn-end",
			"BeforeTool:run_shell_command": "tool-start",
			"AfterTool:run_shell_command": "tool-end",
			"BeforeTool:write_file": "tool-start",
			"AfterTool:write_file": "tool-end",
			"Notification:ToolPermission": "needs-input",
		});
		for (const kind of Object.values(kinds)) expect(kind).toBeDefined();
	});

	it("stamps the given time and the hook source", () => {
		expect(normalizeGeminiHook(payload("BeforeAgent"), 1234)).toEqual({
			source: "hook",
			kind: "turn-start",
			at: 1234,
			detail: expect.any(String),
		});
	});

	it("carries the dialog title of a permission notification", () => {
		const s = normalizeGeminiHook(payload("Notification:ToolPermission"), 0);
		expect(s?.kind).toBe("needs-input");
		expect(s?.detail).toMatch(/^Confirm /);
	});

	it("names the tool and its command", () => {
		const s = normalizeGeminiHook(payload("BeforeTool:run_shell_command"), 0);
		expect(s?.detail).toMatch(/^run_shell_command: \S/);
	});

	it("drops the placeholder response of a failed turn", () => {
		const s = normalizeGeminiHook(payload("AfterAgent:no-response"), 0);
		expect(s).toMatchObject({ kind: "turn-end", detail: null });
	});

	it("ignores other notifications, model hooks and junk", () => {
		expect(
			normalizeGeminiHook(
				{ hook_event_name: "Notification", notification_type: "Other" },
				0,
			),
		).toBeNull();
		expect(
			normalizeGeminiHook({ hook_event_name: "BeforeModel" }, 0),
		).toBeNull();
		expect(
			normalizeGeminiHook({ hook_event_name: "PreCompress" }, 0),
		).toBeNull();
		expect(normalizeGeminiHook(null, 0)).toBeNull();
		expect(normalizeGeminiHook("AfterAgent", 0)).toBeNull();
		expect(normalizeGeminiHook([], 0)).toBeNull();
		expect(normalizeGeminiHook({ hook_event_name: 7 }, 0)).toBeNull();
	});
});
