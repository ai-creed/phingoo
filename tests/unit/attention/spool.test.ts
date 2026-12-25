// @vitest-environment node
import {
	appendFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	parseSpoolLine,
	pruneSpool,
	SpoolTailer,
	type SpoolEvent,
} from "../../../services/attention/spool";

const FIXTURE = join(
	__dirname,
	"../../fixtures/attention/hooks/claude-2.1.358-print-session.spool.jsonl",
);

const line = (event: string, extra: Record<string, unknown> = {}) =>
	`${JSON.stringify({ ts: 1_800_000_000, cli: "claude", event, tsid: "", payload: { session_id: "s", cwd: "/r", ...extra } })}\n`;

describe("parseSpoolLine", () => {
	it("reads the lines a real Claude Code 2.1.358 session spooled", () => {
		const events = readFileSync(FIXTURE, "utf8")
			.split("\n")
			.map(parseSpoolLine)
			.filter((e): e is SpoolEvent => e !== null);
		expect(events.map((e) => e.event)).toEqual([
			"SessionStart",
			"UserPromptSubmit",
			"PreToolUse",
			"PostToolUse",
			"Stop",
			"SessionEnd",
		]);
		for (const e of events) {
			expect(e.cli).toBe("claude");
			expect(e.terminalSessionId).toBe("term-42");
			expect(e.sessionId).toBe("5fcdec67-1710-41ce-8a14-ab7b3b98e7e7");
			expect(e.cwd).toMatch(/t2\/proj$/);
			expect(e.transcriptPath).toMatch(/5fcdec67.*\.jsonl$/);
			expect(e.ts).toBeGreaterThan(1.7e12);
		}
	});

	it("rejects junk and half-written lines", () => {
		expect(parseSpoolLine("")).toBeNull();
		expect(parseSpoolLine("not json")).toBeNull();
		expect(parseSpoolLine('{"ts":1,"cli":"x"}')).toBeNull();
		expect(
			parseSpoolLine('{"ts":1,"cli":"claude","event":"Stop","tsid":"","pay'),
		).toBeNull();
	});

	it("reads ids from the shapes other CLIs use", () => {
		const codex = parseSpoolLine(
			'{"ts":1800000000,"cli":"codex","event":"notify","tsid":"","payload":{"type":"agent-turn-complete","thread-id":"th","cwd":"/c"}}',
		);
		expect(codex).toMatchObject({ sessionId: "th", cwd: "/c" });
		const opencode = parseSpoolLine(
			'{"ts":1800000000123,"cli":"opencode","event":"session.idle","tsid":"","cwd":"/o","payload":{"type":"session.idle","properties":{"sessionID":"ses_1"}}}',
		);
		expect(opencode).toMatchObject({
			sessionId: "ses_1",
			cwd: "/o",
			ts: 1800000000123,
		});
	});
});

describe("SpoolTailer", () => {
	let dir: string;
	let seen: SpoolEvent[];
	const file = () => join(dir, "claude.jsonl");
	const tailer = (from: "end" | "start" = "end") =>
		new SpoolTailer({
			dir,
			from,
			watch: false,
			pollMs: 0,
			onEvent: (e) => seen.push(e),
		});

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "phingoo-spool-"));
		seen = [];
	});
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	it("from=end skips the backlog and delivers only new lines, once", () => {
		writeFileSync(file(), line("Old"));
		const t = tailer();
		t.start();
		expect(seen).toHaveLength(0);
		appendFileSync(file(), line("Stop"));
		expect(t.readOnce()).toBe(1);
		expect(t.readOnce()).toBe(0);
		expect(seen.map((e) => e.event)).toEqual(["Stop"]);
		t.stop();
	});

	it("from=start replays the backlog; a half-written line waits for its newline", () => {
		writeFileSync(file(), line("A") + line("B").slice(0, 20));
		const t = tailer("start");
		t.start();
		expect(seen.map((e) => e.event)).toEqual(["A"]);
		appendFileSync(file(), line("B").slice(20));
		t.readOnce();
		expect(seen.map((e) => e.event)).toEqual(["A", "B"]);
		t.stop();
	});

	it("creates a missing spool directory and picks up files that appear later", () => {
		rmSync(dir, { recursive: true, force: true });
		const t = tailer();
		t.start();
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "codex.jsonl"), line("notify"));
		t.readOnce();
		expect(seen).toHaveLength(1);
		t.stop();
	});

	it("loses nothing when the hook rotates the file between reads", () => {
		writeFileSync(file(), line("A"));
		const t = tailer("start");
		t.start();
		appendFileSync(file(), line("B")); // unread when the rotation happens
		renameSync(file(), `${file()}.1`);
		writeFileSync(file(), line("C"));
		t.readOnce();
		expect(seen.map((e) => e.event)).toEqual(["A", "B", "C"]);
		t.stop();
	});

	it("skips unparseable lines without stopping", () => {
		writeFileSync(file(), `garbage\n${line("Stop")}`);
		const t = tailer("start");
		t.start();
		expect(seen.map((e) => e.event)).toEqual(["Stop"]);
		t.stop();
	});
});

describe("pruneSpool", () => {
	it("removes only old rotated files", () => {
		const dir = mkdtempSync(join(tmpdir(), "phingoo-prune-"));
		const now = Date.now();
		const old = join(dir, "claude.jsonl.1");
		const fresh = join(dir, "codex.jsonl.1");
		const live = join(dir, "claude.jsonl");
		for (const f of [old, fresh, live]) writeFileSync(f, "x");
		const longAgo = new Date(now - 30 * 24 * 3600 * 1000);
		utimesSync(old, longAgo, longAgo);
		utimesSync(live, longAgo, longAgo);
		expect(pruneSpool(dir, now)).toEqual([old]);
		expect(pruneSpool(join(dir, "missing"), now)).toEqual([]);
		rmSync(dir, { recursive: true, force: true });
	});
});
