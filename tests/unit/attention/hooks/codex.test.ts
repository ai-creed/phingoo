import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	normalizeCodexHook,
	normalizeCodexTranscript,
} from "../../../../services/attention/detector/hooks/codex";

// Payloads are real: cut from recorded codex-cli sessions (see each
// fixture's `session`), unmodified.
const DIR = path.resolve(__dirname, "../../../fixtures/attention/codex/hooks");

function payload(name: string): unknown {
	const file = JSON.parse(
		readFileSync(path.join(DIR, `${name}.json`), "utf8"),
	) as { payload: unknown };
	return file.payload;
}

describe("normalizeCodexHook", () => {
	it.each([
		["SessionStart", "session-start"],
		["UserPromptSubmit", "turn-start"],
		["PreToolUse-Bash", "tool-start"],
		["PostToolUse-Bash", "tool-end"],
		["PermissionRequest-Bash", "needs-input"],
		["Stop", "turn-end"],
		["notify-turn-complete", "turn-end"],
	])("maps the real %s payload to %s", (fixture, kind) => {
		const signal = normalizeCodexHook(payload(fixture), 1234);
		expect(signal).toMatchObject({ source: "hook", kind, at: 1234 });
	});

	it("names the command in a permission request", () => {
		const signal = normalizeCodexHook(payload("PermissionRequest-Bash"), 1);
		expect(signal?.detail).toMatch(/^Permission needed: Bash: \S/);
	});

	it("carries the last assistant message on turn end", () => {
		expect(normalizeCodexHook(payload("Stop"), 1)?.detail).toBeTruthy();
		expect(
			normalizeCodexHook(payload("notify-turn-complete"), 1)?.detail,
		).toBeTruthy();
	});

	it("ignores the notify fired by Codex's internal thread-title request", () => {
		// Fires milliseconds after the first prompt, while the turn is running.
		expect(normalizeCodexHook(payload("notify-title-request"), 1)).toBeNull();
	});

	it("maps an Interrupt hook to turn end and SessionEnd to session end", () => {
		expect(
			normalizeCodexHook({ hook_event_name: "Interrupt" }, 5),
		).toMatchObject({ kind: "turn-end", detail: "interrupted" });
		expect(
			normalizeCodexHook({ hook_event_name: "SessionEnd", reason: "exit" }, 5),
		).toMatchObject({ kind: "session-end", detail: "exit" });
	});

	it("returns null for events that say nothing about the run state", () => {
		expect(normalizeCodexHook({ hook_event_name: "PreCompact" }, 1)).toBeNull();
		expect(
			normalizeCodexHook({ hook_event_name: "SubagentStop" }, 1),
		).toBeNull();
		expect(normalizeCodexHook({ type: "something-new" }, 1)).toBeNull();
	});

	it("returns null for payloads that are not objects", () => {
		for (const bad of [null, undefined, "x", 3, [], true]) {
			expect(normalizeCodexHook(bad, 1)).toBeNull();
		}
	});
});

// Rollout records of real-model sessions (ChatGPT login), unmodified.
describe("normalizeCodexTranscript", () => {
	it.each([
		["rollout-task-started", "turn-start"],
		["rollout-task-complete", "turn-end"],
		["rollout-turn-aborted", "turn-end"],
		["rollout-task-complete-error", "error"],
	])("maps the real %s record to %s", (fixture, kind) => {
		const signal = normalizeCodexTranscript(payload(fixture), 4321);
		// `at` is the caller's clock, not the record's own timestamp.
		expect(signal).toMatchObject({ source: "transcript", kind, at: 4321 });
	});

	it("says why a turn was aborted and what the API refused", () => {
		expect(
			normalizeCodexTranscript(payload("rollout-turn-aborted"), 1)?.detail,
		).toBe("interrupted");
		expect(
			normalizeCodexTranscript(payload("rollout-task-complete-error"), 1)
				?.detail,
		).toMatch(/model is not supported/);
	});

	it("returns null for records that say nothing and for non-objects", () => {
		expect(
			normalizeCodexTranscript(
				{ type: "event_msg", payload: { type: "token_count" } },
				1,
			),
		).toBeNull();
		for (const bad of [null, undefined, "x", 3, []]) {
			expect(normalizeCodexTranscript(bad, 1)).toBeNull();
		}
	});
});
