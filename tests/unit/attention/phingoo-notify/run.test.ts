// @vitest-environment node
import { EventEmitter } from "node:events";
import {
	appendFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentRunVerdict } from "../../../../services/attention/detector";
import type { Notice } from "../../../../tools/phingoo-notify/src/os-notify";
import { runWrapped } from "../../../../tools/phingoo-notify/src/run";

// End to end, headless: a real pty, a real headless xterm, the real detector.
// The "agent" replays the exact bytes a real Claude Code 2.1.358 wrote up to
// its "Do you want to proceed?" dialog (recorded in this repo's fixtures).
const FIX = join(__dirname, "../../../fixtures/attention/notify");
const FAKE = join(FIX, "fake-agent.mjs");
const BYTES = join(FIX, "claude-2.1.358-permission-dialog.pty.b64");

function until(cond: () => boolean, ms = 8000): Promise<void> {
	return new Promise((resolve, reject) => {
		const start = Date.now();
		const t = setInterval(() => {
			if (cond()) {
				clearInterval(t);
				resolve();
			} else if (Date.now() - start > ms) {
				clearInterval(t);
				reject(new Error("timed out"));
			}
		}, 20);
	});
}

describe.runIf(process.platform !== "win32")(
	"phingoo-notify run (real pty)",
	() => {
		let dir: string;
		let out: string;
		let notices: Notice[];
		let verdicts: AgentRunVerdict[];
		let input: EventEmitter;
		const start = (
			exitCode: number,
			extra: Partial<Parameters<typeof runWrapped>[0]> = {},
		) =>
			runWrapped({
				command: process.execPath,
				args: [FAKE, BYTES, String(exitCode)],
				cwd: dir,
				env: { PATH: process.env.PATH, HOME: dir, TERM: "xterm-256color" },
				agent: "claude",
				cols: 100,
				rows: 30,
				output: { write: (d: string) => void (out += d) },
				input: input as never,
				notify: (n) => void notices.push(n),
				onVerdict: (v) => void verdicts.push(v),
				spoolDir: join(dir, "spool"),
				sampleMs: 25,
				...extra,
			});

		beforeEach(() => {
			dir = mkdtempSync(join(tmpdir(), "phingoo-run-"));
			out = "";
			notices = [];
			verdicts = [];
			input = new EventEmitter();
		});
		afterEach(() => rmSync(dir, { recursive: true, force: true }));

		it("notifies when the wrapped agent shows a real permission dialog, and mirrors it unchanged", async () => {
			const startedAt = Date.now();
			const done = start(0);
			await until(() => notices.length > 0);
			const delay = Date.now() - startedAt;
			expect(notices).toEqual([
				{
					state: "waiting",
					title: `Claude Code needs you — ${dir.split("/").pop()}`,
					body: "Do you want to proceed?",
				},
			]);
			expect(verdicts.at(-1)).toMatchObject({
				state: "waiting",
				source: "screen",
				rule: "claude.dialog",
			});
			// process start + the adapter's settle time; far inside the 2 s target
			expect(delay).toBeLessThan(2000);
			// The mirror is what the agent wrote, nothing added or removed. (The
			// replaying pty's own line discipline turns the recording's "\n" into
			// "\r\n" a second time; that is the fixture, not the mirror.)
			const eol = (s: string) => s.replace(/\r+\n/g, "\n");
			const recorded = Buffer.from(
				readFileSync(BYTES, "utf8"),
				"base64",
			).toString("utf8");
			expect(eol(out)).toBe(eol(recorded));

			// It is announced once, not on every repaint or poll.
			await new Promise((r) => setTimeout(r, 300));
			expect(notices).toHaveLength(1);

			input.emit("data", "1");
			expect(await done).toBe(0);
			expect(out).toMatch(/answered\r+\n$/);
		});

		it("reports a non-zero exit as a failure and returns the agent's exit code", async () => {
			const done = start(3);
			await until(() => notices.length > 0);
			input.emit("data", Buffer.from("\r"));
			expect(await done).toBe(3);
			expect(notices.map((n) => n.state)).toEqual(["waiting", "failed"]);
			expect(notices[1].body).toBe("exited with code 3");
		});

		it("honours the per-state switches", async () => {
			const done = start(0, {
				settings: { waiting: false, failed: true, done: true },
			});
			await until(() => verdicts.some((v) => v.state === "waiting"));
			input.emit("data", "1");
			await done;
			expect(notices.filter((n) => n.state === "waiting")).toEqual([]);
		});

		it("takes this session's hook events from the spool, and only this session's", async () => {
			const spool = join(dir, "spool");
			mkdirSync(spool, { recursive: true });
			const done = start(0, {
				env: {
					PATH: process.env.PATH,
					HOME: dir,
					TERM: "xterm-256color",
					PHINGOO_TERMINAL_SESSION_ID: "mine",
				},
				settings: { waiting: false, failed: true, done: true },
			});
			await until(() => verdicts.some((v) => v.state === "waiting"));
			const line = (tsid: string, event: string) =>
				`${JSON.stringify({ ts: Math.floor(Date.now() / 1000) + 5, cli: "claude", event, tsid, payload: { session_id: "s", cwd: dir, error_type: "rate_limit" } })}\n`;
			appendFileSync(
				join(spool, "claude.jsonl"),
				line("someone-else", "StopFailure"),
			);
			await new Promise((r) => setTimeout(r, 700));
			expect(notices).toEqual([]);
			appendFileSync(join(spool, "claude.jsonl"), line("mine", "StopFailure"));
			await until(() => notices.length > 0);
			expect(notices[0]).toMatchObject({ state: "failed" });
			expect(verdicts.at(-1)).toMatchObject({
				state: "failed",
				source: "hook",
			});
			input.emit("data", "1");
			await done;
		});

		it("rejects when the command cannot be started", async () => {
			await expect(
				runWrapped({
					command: join(dir, "does-not-exist"),
					args: [],
					cwd: dir,
					env: { PATH: "" },
					cols: 80,
					rows: 24,
					output: { write: () => undefined },
					notify: () => undefined,
					spoolDir: null,
				}).then((code) => {
					// node-pty reports a missing binary as an immediate non-zero exit
					if (code !== 0) throw new Error(`exit ${code}`);
				}),
			).rejects.toThrow();
		});
	},
);
