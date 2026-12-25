// @vitest-environment node
import { execFileSync, spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	buildArgvHookCommand,
	buildStdinHookCommand,
	HOOK_MARKER,
	HOOK_PAYLOAD_CAP_BYTES,
	isPhingooHookCommand,
	SPOOL_ROTATE_BYTES,
} from "../../../services/attention/hook-command";
import { parseSpoolLine } from "../../../services/attention/spool";

// These tests RUN the generated shell command with /bin/sh, the way an agent
// CLI would, so they prove the hook itself and not a model of it.
const posix = process.platform !== "win32";

describe.runIf(posix)("hook command (executed with sh)", () => {
	let dir: string;
	const env = () => ({
		PATH: process.env.PATH ?? "",
		HOME: dir,
		PHINGOO_ATTENTION_DIR: join(dir, "att"),
	});
	const spool = (cli: string) => join(dir, "att", "spool", `${cli}.jsonl`);
	const runStdin = (
		command: string,
		input: string,
		extraEnv: Record<string, string> = {},
	) =>
		spawnSync("sh", ["-c", command], {
			input,
			env: { ...env(), ...extraEnv },
			encoding: "utf8",
		});

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "phingoo-hook-"));
	});
	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("appends exactly one parseable line, prints nothing, exits 0", () => {
		const cmd = buildStdinHookCommand({ cli: "claude", event: "Stop" });
		const payload = { session_id: "s1", cwd: '/w t/it\'s "x"', n: 1 };
		const r = runStdin(cmd, JSON.stringify(payload), {
			PHINGOO_TERMINAL_SESSION_ID: "term-7",
		});
		expect(r.status).toBe(0);
		expect(r.stdout).toBe("");
		expect(r.stderr).toBe("");
		const lines = readFileSync(spool("claude"), "utf8").split("\n");
		expect(lines).toHaveLength(2);
		expect(lines[1]).toBe("");
		const ev = parseSpoolLine(lines[0]);
		expect(ev).toMatchObject({
			cli: "claude",
			event: "Stop",
			terminalSessionId: "term-7",
			sessionId: "s1",
			cwd: '/w t/it\'s "x"',
			truncated: false,
		});
		expect(ev?.payload).toEqual(payload);
		expect(Math.abs((ev?.ts ?? 0) - Date.now())).toBeLessThan(5000);
	});

	it("joins a pretty-printed payload onto one line", () => {
		const cmd = buildStdinHookCommand({ cli: "gemini", event: "AfterAgent" });
		runStdin(cmd, JSON.stringify({ session_id: "g", a: [1, 2] }, null, 2));
		const text = readFileSync(spool("gemini"), "utf8");
		expect(text.trimEnd().split("\n")).toHaveLength(1);
		expect(parseSpoolLine(text)?.payload).toEqual({
			session_id: "g",
			a: [1, 2],
		});
	});

	it("prints the CLI's required empty reply when one is configured", () => {
		const cmd = buildStdinHookCommand({
			cli: "gemini",
			event: "BeforeTool",
			reply: "{}",
		});
		const r = runStdin(cmd, "{}");
		expect(r.status).toBe(0);
		expect(r.stdout).toBe("{}\n");
	});

	it("records an empty stdin as a null payload", () => {
		runStdin(buildStdinHookCommand({ cli: "claude", event: "Stop" }), "");
		expect(
			parseSpoolLine(readFileSync(spool("claude"), "utf8"))?.payload,
		).toBeNull();
	});

	it("caps an oversized payload and still records a routable event", () => {
		const cmd = buildStdinHookCommand({ cli: "claude", event: "PostToolUse" });
		const big = JSON.stringify({
			session_id: "big-1",
			cwd: "/repo",
			tool_name: "Read",
			tool_response: "x".repeat(HOOK_PAYLOAD_CAP_BYTES * 2),
		});
		expect(runStdin(cmd, big).status).toBe(0);
		const line = readFileSync(spool("claude"), "utf8").trimEnd();
		expect(line.length).toBeLessThan(HOOK_PAYLOAD_CAP_BYTES + 300);
		expect(parseSpoolLine(line)).toMatchObject({
			event: "PostToolUse",
			sessionId: "big-1",
			cwd: "/repo",
			truncated: true,
			payload: { hook_event_name: "PostToolUse", tool_name: "Read" },
		});
	});

	it("rotates the spool file once it passes the size bound", () => {
		mkdirSync(join(dir, "att", "spool"), { recursive: true });
		writeFileSync(spool("claude"), "x".repeat(SPOOL_ROTATE_BYTES + 1));
		runStdin(buildStdinHookCommand({ cli: "claude", event: "Stop" }), "{}");
		expect(readFileSync(`${spool("claude")}.1`).length).toBe(
			SPOOL_ROTATE_BYTES + 1,
		);
		expect(readFileSync(spool("claude"), "utf8").split("\n")).toHaveLength(2);
	});

	it("exits 0 silently when the spool cannot be written", () => {
		const blocked = join(dir, "blocked");
		writeFileSync(blocked, "a file where the directory should be");
		chmodSync(blocked, 0o400);
		const r = runStdin(
			buildStdinHookCommand({ cli: "claude", event: "Stop" }),
			"{}",
			{
				PHINGOO_ATTENTION_DIR: join(blocked, "att"),
			},
		);
		expect(r.status).toBe(0);
		expect(r.stdout).toBe("");
		expect(r.stderr).toBe("");
	});

	it("is recognizable as ours and survives a different login shell's quoting", () => {
		const cmd = buildStdinHookCommand({ cli: "claude", event: "Stop" });
		expect(isPhingooHookCommand(cmd)).toBe(true);
		expect(cmd).toContain(HOOK_MARKER);
		// The script is wrapped in single quotes, so it must contain none.
		const inner = cmd.slice(cmd.indexOf("'") + 1, cmd.lastIndexOf("'"));
		expect(inner).not.toContain("'");
		expect(() =>
			buildStdinHookCommand({ cli: "a b", event: "Stop" }),
		).toThrow();
		expect(() => buildStdinHookCommand({ cli: "c", event: 'x";rm' })).toThrow();
	});

	it("argv form (Codex notify): spools the last argument", () => {
		const argv = buildArgvHookCommand("codex", "notify");
		const payload =
			'{"type":"agent-turn-complete","thread-id":"t1","cwd":"/p"}';
		const out = execFileSync(argv[0], [...argv.slice(1), payload], {
			env: env(),
			encoding: "utf8",
		});
		expect(out).toBe("");
		expect(parseSpoolLine(readFileSync(spool("codex"), "utf8"))).toMatchObject({
			cli: "codex",
			event: "notify",
			sessionId: "t1",
			cwd: "/p",
		});
	});

	it("argv form chains the user's previous notifier with the same payload", () => {
		const seen = join(dir, "seen.txt");
		const theirs = join(dir, "their-notifier.sh");
		writeFileSync(theirs, `#!/bin/sh\nprintf '%s|' "$@" > "${seen}"\n`);
		chmodSync(theirs, 0o755);
		const argv = [...buildArgvHookCommand("codex", "notify"), theirs, "--flag"];
		const payload = '{"type":"agent-turn-complete","thread-id":"t2"}';
		execFileSync(argv[0], [...argv.slice(1), payload], { env: env() });
		expect(readFileSync(seen, "utf8")).toBe(`--flag|${payload}|`);
		expect(
			parseSpoolLine(readFileSync(spool("codex"), "utf8"))?.sessionId,
		).toBe("t2");
	});

	it("argv form still runs the user's notifier when the spool is unwritable", () => {
		const seen = join(dir, "seen.txt");
		const theirs = join(dir, "n.sh");
		writeFileSync(theirs, `#!/bin/sh\necho ran > "${seen}"\n`);
		chmodSync(theirs, 0o755);
		const blocked = join(dir, "blocked");
		writeFileSync(blocked, "");
		const argv = [...buildArgvHookCommand("codex", "notify"), theirs];
		execFileSync(argv[0], [...argv.slice(1), "{}"], {
			env: { ...env(), PHINGOO_ATTENTION_DIR: join(blocked, "x") },
		});
		expect(existsSync(seen)).toBe(true);
	});
});
