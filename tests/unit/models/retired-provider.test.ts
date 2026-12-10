import { describe, expect, it } from "vitest";
import {
	isRetiredHaxPath,
	toUsageProvider,
} from "../../../shared/models/retired-provider.js";

describe("retired provider mapping", () => {
	it.each(["claude", "codex", "cursor", "antigravity"])("keeps %s", (id) => {
		expect(toUsageProvider(id)).toBe(id);
	});
	it.each(["ezio", "mystery", ""])("maps %j to other", (raw) => {
		expect(toUsageProvider(raw)).toBe("other");
	});
	it("recognises hax paths on POSIX and Windows", () => {
		expect(
			isRetiredHaxPath("/home/me/.local/state/hax/sessions/d/f.jsonl"),
		).toBe(true);
		expect(
			isRetiredHaxPath(
				"C:\\Users\\me\\.local\\state\\hax\\sessions\\d\\f.jsonl",
			),
		).toBe(true);
		expect(isRetiredHaxPath("/home/me/.claude/projects/p/s.jsonl")).toBe(false);
	});
});
