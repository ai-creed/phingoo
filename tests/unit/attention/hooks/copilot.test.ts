import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeCopilotHook } from "../../../../services/attention/detector/hooks/copilot";

// Real hook payloads (stdin JSON) captured from GitHub Copilot CLI
// 1.0.118–1.0.128 corpus sessions. Only `error.stack` was cut to its first
// line; everything else is as delivered.
type Captured = Record<
	string,
	{ name: string; session: string; payload: unknown }
>;
const CAPTURED = JSON.parse(
	readFileSync(
		path.resolve(__dirname, "../../../fixtures/attention/copilot/hooks.json"),
		"utf8",
	),
) as Captured;
const signal = (key: string, at = 1000) =>
	normalizeCopilotHook(CAPTURED[key].payload, at);

describe("normalizeCopilotHook", () => {
	it("recognizes each event from its fields alone (the payload has no event name)", () => {
		expect(signal("sessionStart")?.kind).toBe("session-start");
		expect(signal("userPromptSubmitted")?.kind).toBe("turn-start");
		expect(signal("preToolUse")?.kind).toBe("tool-start");
		expect(signal("postToolUse")?.kind).toBe("tool-end");
		expect(signal("agentStop")?.kind).toBe("turn-end");
		expect(signal("sessionEnd")?.kind).toBe("session-end");
	});

	it("maps permissionRequest and the permission notification to needs-input", () => {
		const request = signal("permissionRequest", 7);
		expect(request).toMatchObject({
			source: "hook",
			kind: "needs-input",
			at: 7,
		});
		expect(request?.detail).toMatch(/^bash: \S/);
		const notification = signal("notification");
		expect(notification?.kind).toBe("needs-input");
		expect(notification?.detail).toMatch(/^Run command: /);
	});

	it("does not call a 'recoverable' model error a failure (retry and final look the same)", () => {
		expect(signal("errorOccurred:rate-limit")).toBeNull();
		expect(signal("errorOccurred:final")).toBeNull();
		const fatal = {
			...(CAPTURED["errorOccurred:final"].payload as Record<string, unknown>),
			recoverable: false,
		};
		const s = normalizeCopilotHook(fatal, 1);
		expect(s?.kind).toBe("error");
		expect(s?.detail).toMatch(/account is not active/);
	});

	it("accepts an explicit event name from a wrapper", () => {
		expect(normalizeCopilotHook({ event: "agentStop" }, 1)?.kind).toBe(
			"turn-end",
		);
		expect(normalizeCopilotHook({ hook_event_name: "Stop" }, 1)?.kind).toBe(
			"turn-end",
		);
	});

	it("ignores unrelated payloads", () => {
		expect(normalizeCopilotHook(null, 1)).toBeNull();
		expect(normalizeCopilotHook({ sessionId: "x" }, 1)).toBeNull();
		expect(
			normalizeCopilotHook(
				{ notification_type: "idle_prompt", message: "hi" },
				1,
			),
		).toBeNull();
	});
});
