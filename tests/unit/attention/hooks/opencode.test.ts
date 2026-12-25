import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { normalizeKiloHook } from "../../../../services/attention/detector/hooks/kilo";
import {
	normalizeOpencodeHook,
	resetOpencodeHookMemory,
} from "../../../../services/attention/detector/hooks/opencode";

// Real plugin-bus events captured from opencode 1.18–1.19 corpus sessions
// (`session` in the fixture says which one), unmodified.
type Captured = Record<
	string,
	{ name: string; session: string; payload: unknown }
>;
const CAPTURED = JSON.parse(
	readFileSync(
		path.resolve(__dirname, "../../../fixtures/attention/opencode/hooks.json"),
		"utf8",
	),
) as Captured;
const payload = (key: string) => CAPTURED[key].payload;
const kind = (key: string, at = 1000) =>
	normalizeOpencodeHook(payload(key), at)?.kind ?? null;

describe("normalizeOpencodeHook", () => {
	beforeEach(() => resetOpencodeHookMemory());

	it("maps busy/retry status to a running turn and idle to its end", () => {
		expect(kind("session.status:busy")).toBe("turn-start");
		expect(kind("session.status:retry")).toBe("turn-start");
		expect(kind("session.status:idle")).toBe("turn-end");
		expect(kind("session.idle")).toBe("turn-end");
		expect(kind("session.created")).toBe("session-start");
	});

	it("maps permission.asked to needs-input with the permission and pattern", () => {
		const s = normalizeOpencodeHook(payload("permission.asked"), 42);
		expect(s).toMatchObject({ source: "hook", kind: "needs-input", at: 42 });
		expect(s?.detail).toMatch(/^bash: /);
	});

	it("an approval resumes work; a rejection is left to the idle that follows", () => {
		expect(kind("permission.replied:once")).toBe("tool-start");
		expect(kind("permission.replied:reject")).toBeNull();
	});

	it("an API error is an error and the idle events right after it do not undo it", () => {
		const raw = payload("session.error:APIError") as {
			properties: { sessionID: string };
		};
		const error = normalizeOpencodeHook(raw, 5000);
		expect(error?.kind).toBe("error");
		expect(error?.detail).toMatch(/\S/);
		const idle = {
			type: "session.idle",
			properties: { sessionID: raw.properties.sessionID },
		};
		expect(normalizeOpencodeHook(idle, 5010)).toBeNull();
		expect(normalizeOpencodeHook(idle, 9000)?.kind).toBe("turn-end");
	});

	it("a user abort and a context overflow (auto-compaction) are not failures", () => {
		expect(kind("session.error:MessageAbortedError")).toBeNull();
		expect(kind("session.error:ContextOverflowError")).toBeNull();
		expect(kind("session.compacted")).toBeNull();
	});

	it("ignores anything that is not a bus event", () => {
		expect(normalizeOpencodeHook(null, 1)).toBeNull();
		expect(normalizeOpencodeHook("session.idle", 1)).toBeNull();
		expect(
			normalizeOpencodeHook({ type: "message.updated", properties: {} }, 1),
		).toBeNull();
	});

	it("Kilo CLI shares the normalizer", () => {
		expect(normalizeKiloHook(payload("permission.asked"), 1)?.kind).toBe(
			"needs-input",
		);
	});
});
