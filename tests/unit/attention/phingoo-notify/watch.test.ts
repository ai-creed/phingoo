// @vitest-environment node
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Notice } from "../../../../tools/phingoo-notify/src/os-notify";
import {
	startWatch,
	type WatchHandle,
} from "../../../../tools/phingoo-notify/src/watch";

describe("phingoo-notify watch", () => {
	let home: string;
	let clock: number;
	let notices: Notice[];
	let log: string[];
	let handle: WatchHandle;
	const spool = () => join(home, ".phingoo", "attention", "spool");
	const transcript = () =>
		join(home, ".claude", "projects", "-repo", "sess-9.jsonl");
	const hook = (event: string, extra: Record<string, unknown> = {}) =>
		appendFileSync(
			join(spool(), "claude.jsonl"),
			`${JSON.stringify({ ts: Math.floor(clock / 1000), cli: "claude", event, tsid: "", payload: { session_id: "sess-9", cwd: "/work/repo", ...extra } })}\n`,
		);
	const line = (o: Record<string, unknown>) =>
		appendFileSync(
			transcript(),
			`${JSON.stringify({ isSidechain: false, sessionId: "sess-9", cwd: "/work/repo", timestamp: new Date(clock).toISOString(), ...o })}\n`,
		);

	beforeEach(() => {
		home = mkdtempSync(join(tmpdir(), "phingoo-watch-"));
		clock = Date.parse("2026-12-25T12:00:00Z");
		notices = [];
		log = [];
		mkdirSync(spool(), { recursive: true });
		mkdirSync(join(home, ".claude", "projects", "-repo"), { recursive: true });
		handle = startWatch({
			home,
			env: {},
			now: () => clock,
			manual: true,
			notify: (n) => void notices.push(n),
			log: (l) => void log.push(l),
		});
	});
	afterEach(() => {
		handle.stop();
		rmSync(home, { recursive: true, force: true });
	});

	it("raises 'needs you' for an agent in another terminal from its hook", () => {
		hook("UserPromptSubmit");
		handle.tick();
		clock += 1000;
		hook("PermissionRequest", { tool_name: "Bash" });
		handle.tick();
		expect(notices).toEqual([
			{
				state: "waiting",
				title: "Claude Code needs you — repo",
				body: "Permission needed: Bash",
			},
		]);
		clock += 1000;
		hook("PostToolUse", { tool_name: "Bash" });
		clock += 1000;
		hook("Stop", { last_assistant_message: "All set." });
		handle.tick();
		expect(notices.map((n) => n.state)).toEqual(["waiting", "done"]);
		expect(notices[1].body).toBe("All set.");
		expect(log.at(-1)).toBe("Claude Code /work/repo: done — All set.");
		expect(handle.sessions()).toHaveLength(1);
	});

	it("follows a session from its transcript alone (turn finished), without hooks", () => {
		line({ type: "user", message: { role: "user", content: "do it" } });
		handle.tick();
		clock += 2000;
		line({
			type: "assistant",
			message: {
				role: "assistant",
				stop_reason: "end_turn",
				content: [{ type: "text", text: "Finished." }],
			},
		});
		handle.tick();
		expect(notices).toEqual([
			{ state: "done", title: "Claude Code is done — repo", body: "Finished." },
		]);
	});

	it("does not announce history it finds at startup", () => {
		handle.stop();
		line({ type: "user", message: { role: "user", content: "old" } });
		line({
			type: "assistant",
			message: {
				role: "assistant",
				stop_reason: "end_turn",
				content: [{ type: "text", text: "Old answer." }],
			},
		});
		notices = [];
		handle = startWatch({
			home,
			env: {},
			now: () => clock,
			manual: true,
			notify: (n) => void notices.push(n),
		});
		expect(handle.sessions().map((s) => s.verdict.state)).toEqual(["done"]);
		expect(notices).toEqual([]);
		clock += 1000;
		line({ type: "user", message: { role: "user", content: "new" } });
		clock += 1000;
		line({
			type: "assistant",
			message: {
				role: "assistant",
				stop_reason: "end_turn",
				content: [{ type: "text", text: "New answer." }],
			},
		});
		handle.tick();
		expect(notices.map((n) => n.body)).toEqual(["New answer."]);
	});
});
