import { describe, expect, it } from "vitest";
import {
	isRetiredHaxPath,
	isRetiredLaunchCommand,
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
	it.each([
		"ezio",
		"whisper collab mount ezio",
		"  ezio ",
		" whisper collab mount ezio  ",
	])("treats %j as a retired launch command", (command) => {
		expect(isRetiredLaunchCommand(command)).toBe(true);
	});
	it.each([
		"ezio --flag",
		"cd x; ezio",
		"claude",
		"whisper collab mount claude",
		"",
	])("keeps %j as a normal launch command", (command) => {
		expect(isRetiredLaunchCommand(command)).toBe(false);
	});
});
