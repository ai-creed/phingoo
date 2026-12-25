// @vitest-environment node
import {
	appendFileSync,
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	ExternalSessionWatcher,
	type ExternalSessionChange,
} from "../../../services/attention/external-session-watcher";
import type { ReceivedHookEvent } from "../../../services/attention/hook-receiver";
import type { SpoolEvent } from "../../../services/attention/spool";

const FIX = join(__dirname, "../../fixtures/attention/transcript");
const T0 = Date.parse("2026-12-25T15:58:00.000Z");

describe("ExternalSessionWatcher", () => {
	let home: string;
	let clock: number;
	let changes: ExternalSessionChange[];
	const claudeFile = () =>
		join(
			home,
			".claude",
			"projects",
			"-w",
			"5fcdec67-1710-41ce-8a14-ab7b3b98e7e7.jsonl",
		);
	const touch = (file: string) =>
		utimesSync(file, new Date(clock), new Date(clock));
	const watcher = (
		extra: Partial<
			ConstructorParameters<typeof ExternalSessionWatcher>[0]
		> = {},
	) =>
		new ExternalSessionWatcher({
			home,
			now: () => clock,
			onChange: (c) => changes.push(c),
			...extra,
		});
	const hook = (
		over: Partial<SpoolEvent>,
		kind:
			| "needs-input"
			| "turn-end"
			| "tool-end"
			| "turn-start"
			| "session-end",
		at: number,
		result: ReceivedHookEvent["result"] = {
			delivered: true,
			to: "external",
			key: "cwd:/x",
		},
	): ReceivedHookEvent => ({
		event: {
			ts: at,
			cli: "claude",
			event: "E",
			terminalSessionId: null,
			cwd: "/x",
			sessionId: "sess-1",
			transcriptPath: null,
			payload: {},
			truncated: false,
			...over,
		},
		signal: {
			source: "hook",
			kind,
			at,
			detail: kind === "needs-input" ? "Permission needed: Bash" : null,
		},
		result,
	});

	beforeEach(() => {
		home = mkdtempSync(join(tmpdir(), "phingoo-ext-"));
		clock = T0;
		changes = [];
		mkdirSync(join(home, ".claude", "projects", "-w"), { recursive: true });
		mkdirSync(join(home, ".codex", "sessions", "2026", "12", "25"), {
			recursive: true,
		});
	});
	afterEach(() => rmSync(home, { recursive: true, force: true }));

	it("discovers a running Claude Code session from its transcript and reports its state", () => {
		copyFileSync(join(FIX, "claude-2.1.358-print-session.jsonl"), claudeFile());
		touch(claudeFile());
		const w = watcher();
		w.scanOnce();
		const [s] = w.sessions();
		expect(s).toMatchObject({
			key: "claude:5fcdec67-1710-41ce-8a14-ab7b3b98e7e7",
			cli: "claude",
			transcriptPath: claudeFile(),
			seenVia: { hook: false, transcript: true },
		});
		expect(s.cwd).toMatch(/t2\/proj$/);
		expect(s.verdict).toMatchObject({
			state: "done",
			source: "transcript",
			detail: "done",
		});
		expect(changes.map((c) => c.session.verdict.state)).toEqual([
			"working",
			"done",
		]);

		// The user types again in that other terminal.
		clock += 5_000;
		appendFileSync(
			claudeFile(),
			`${JSON.stringify({ type: "user", isSidechain: false, sessionId: s.sessionId, cwd: s.cwd, timestamp: new Date(clock).toISOString(), message: { role: "user", content: "next" } })}\n`,
		);
		w.scanOnce();
		expect(w.sessions()[0].verdict.state).toBe("working");
	});

	it("discovers a Codex session from its rollout (id from the file name, cwd from session_meta)", () => {
		const file = join(
			home,
			".codex",
			"sessions",
			"2026",
			"12",
			"25",
			"rollout-2026-12-25T15-56-27-01a2adea-f97e-79a3-8c96-45a1974c407f.jsonl",
		);
		copyFileSync(join(FIX, "codex-0.180.0-scripted-session.jsonl"), file);
		touch(file);
		const w = watcher();
		w.scanOnce();
		expect(w.sessions()).toHaveLength(1);
		expect(w.sessions()[0]).toMatchObject({
			key: "codex:01a2adea-f97e-79a3-8c96-45a1974c407f",
			verdict: { state: "done", detail: "All done here." },
		});
	});

	it("does not resurrect transcripts nobody is writing any more", () => {
		copyFileSync(join(FIX, "claude-2.1.358-print-session.jsonl"), claudeFile());
		const old = new Date(clock - 3 * 3600 * 1000);
		utimesSync(claudeFile(), old, old);
		const w = watcher();
		w.scanOnce();
		expect(w.sessions()).toHaveLength(0);
	});

	it("a hook reports the permission prompt the transcript cannot show", () => {
		const w = watcher();
		w.ingestHook(hook({}, "turn-start", clock));
		w.ingestHook(hook({}, "needs-input", clock + 100));
		const [s] = w.sessions();
		expect(s.verdict).toMatchObject({
			state: "waiting",
			source: "hook",
			detail: "Permission needed: Bash",
		});
		expect(s.seenVia).toEqual({ hook: true, transcript: false });
		// The transcript's older "tool call" line arrives late: it must not
		// turn "waiting" back into "working".
		writeFileSync(
			join(home, ".claude", "projects", "-w", "sess-1.jsonl"),
			`${JSON.stringify({ type: "assistant", isSidechain: false, sessionId: "sess-1", cwd: "/x", timestamp: new Date(clock + 50).toISOString(), message: { role: "assistant", stop_reason: "tool_use", content: [{ type: "tool_use", name: "Bash" }] } })}\n`,
		);
		clock += 200;
		w.scanOnce();
		expect(w.sessions()).toHaveLength(1);
		expect(w.sessions()[0].verdict.state).toBe("waiting");
		expect(w.sessions()[0].seenVia).toEqual({ hook: true, transcript: true });
		expect(changes.map((c) => c.session.verdict.state)).toEqual([
			"working",
			"waiting",
		]);
	});

	it("sessions in Phingoo's own terminals are not external, by hook or by transcript", () => {
		const w = watcher({ isOwned: ({ cwd }) => cwd === "/owned" });
		w.ingestHook(
			hook(
				{ sessionId: "in-app", terminalSessionId: "term-1" },
				"needs-input",
				clock,
				{ delivered: true, to: "session", key: "term-1" },
			),
		);
		w.ingestHook(
			hook({ sessionId: "by-cwd", cwd: "/owned" }, "needs-input", clock),
		);
		expect(w.sessions()).toHaveLength(0);
		writeFileSync(
			join(home, ".claude", "projects", "-w", "in-app.jsonl"),
			`${JSON.stringify({ type: "user", isSidechain: false, sessionId: "in-app", cwd: "/x", timestamp: new Date(clock).toISOString(), message: { role: "user", content: "hi" } })}\n`,
		);
		w.scanOnce();
		expect(w.sessions()).toHaveLength(0);
	});

	it("drops a session on its end event, and one that has gone silent", () => {
		const w = watcher({ staleMs: 60_000 });
		w.ingestHook(hook({ sessionId: "a" }, "turn-start", clock));
		w.ingestHook(hook({ sessionId: "b" }, "needs-input", clock));
		w.ingestHook(hook({ sessionId: "a" }, "session-end", clock + 10));
		expect(w.sessions().map((s) => s.sessionId)).toEqual(["b"]);
		clock += 61_000;
		w.scanOnce();
		expect(w.sessions()).toHaveLength(0);
		expect(
			changes.filter((c) => c.removed).map((c) => c.session.sessionId),
		).toEqual(["a", "b"]);
	});
});
