import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Terminal } from "@xterm/headless";
import * as pty from "node-pty";
import type {
	CastEvent,
	SessionEvent,
	SessionMeta,
} from "./format.js";
import { loadSplit, sessionDir } from "./split.js";

export type RecorderControl = {
	/** Type into the pty (recorded as an "i" event). */
	send(text: string): void;
	/** The rendered viewport right now, one string per row. */
	screen(): Promise<string[]>;
	/** Resolve when the rendered screen matches; reject on timeout. */
	waitFor(match: RegExp, timeoutMs: number): Promise<string>;
	sleep(ms: number): Promise<void>;
	/** Append a ground-truth event from the driver. */
	event(name: string, data?: unknown): void;
	resize(cols: number, rows: number): void;
	elapsedMs(): number;
	readonly exited: boolean;
	/** Absolute path of events.jsonl; hand it to hooks and model servers. */
	readonly eventsFile: string;
	readonly dir: string;
};

export type RecordOptions = {
	repoRoot: string;
	meta: Omit<
		SessionMeta,
		"startedAtMs" | "durationSec" | "exitCode" | "cols" | "rows" | "command"
	>;
	command: string;
	args: string[];
	cwd: string;
	env?: Record<string, string>;
	cols?: number;
	rows?: number;
	maxSeconds?: number;
	/**
	 * Called with the session directory and events file BEFORE the CLI is
	 * spawned, so hooks / a model server can be pointed at events.jsonl.
	 * Returns extra env for the CLI.
	 */
	prepare?(ctx: {
		dir: string;
		eventsFile: string;
	}): Promise<Record<string, string> | void>;
	drive(ctl: RecorderControl): Promise<void>;
};

export function appendEvent(eventsFile: string, event: SessionEvent): void {
	appendFileSync(eventsFile, `${JSON.stringify(event)}\n`);
}

/** Record one agent session into the corpus. Returns the session directory. */
export async function recordSession(opts: RecordOptions): Promise<string> {
	const cols = opts.cols ?? 120;
	const rows = opts.rows ?? 40;
	const dir = sessionDir(opts.repoRoot, opts.meta, loadSplit(opts.repoRoot));
	mkdirSync(dir, { recursive: true });
	const eventsFile = path.join(dir, "events.jsonl");
	writeFileSync(eventsFile, "");
	const extraEnv = (await opts.prepare?.({ dir, eventsFile })) ?? {};

	const term = new Terminal({ cols, rows, allowProposedApi: true });
	const cast: CastEvent[] = [];
	const startedAtMs = Date.now();
	const rel = () => (Date.now() - startedAtMs) / 1000;
	let exited = false;
	let exitCode: number | null = null;

	const child = pty.spawn(opts.command, opts.args, {
		cols,
		rows,
		cwd: opts.cwd,
		env: {
			...(process.env as Record<string, string>),
			TERM: "xterm-256color",
			COLORTERM: "truecolor",
			...opts.env,
			...extraEnv,
		},
	});
	child.onData((data) => {
		cast.push([rel(), "o", data]);
		term.write(data);
	});
	const exitPromise = new Promise<void>((resolve) => {
		child.onExit((e) => {
			exited = true;
			exitCode = e.exitCode;
			appendEvent(eventsFile, {
				ts: Date.now(),
				kind: "exit",
				name: "exit",
				data: { exitCode: e.exitCode },
			});
			resolve();
		});
	});

	const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
	const screen = () =>
		new Promise<string[]>((resolve) =>
			term.write("", () => {
				const b = term.buffer.active;
				const out: string[] = [];
				for (let i = 0; i < term.rows; i++) {
					out.push(b.getLine(b.baseY + i)?.translateToString(true) ?? "");
				}
				resolve(out);
			}),
		);
	const ctl: RecorderControl = {
		send(text) {
			if (exited) return;
			cast.push([rel(), "i", text]);
			child.write(text);
		},
		screen,
		async waitFor(match, timeoutMs) {
			const deadline = Date.now() + timeoutMs;
			for (;;) {
				const text = (await screen()).join("\n");
				if (match.test(text)) return text;
				if (Date.now() > deadline) {
					throw new Error(`waitFor ${match} timed out:\n${text}`);
				}
				await sleep(100);
			}
		},
		sleep,
		event(name, data) {
			appendEvent(eventsFile, { ts: Date.now(), kind: "driver", name, data });
		},
		resize(c, r) {
			cast.push([rel(), "r", `${c}x${r}`]);
			child.resize(c, r);
			term.resize(c, r);
		},
		elapsedMs: () => Date.now() - startedAtMs,
		get exited() {
			return exited;
		},
		eventsFile,
		dir,
	};

	const timeout = setTimeout(
		() => child.kill(),
		(opts.maxSeconds ?? 300) * 1000,
	);
	let driveError: unknown = null;
	try {
		await opts.drive(ctl);
	} catch (err) {
		driveError = err;
		ctl.event("driver-error", { message: String(err) });
	} finally {
		clearTimeout(timeout);
		if (!exited) child.kill();
		await Promise.race([exitPromise, sleep(3000)]);
	}

	const meta: SessionMeta = {
		...opts.meta,
		command: [opts.command, ...opts.args].join(" "),
		cols,
		rows,
		startedAtMs,
		durationSec: rel(),
		exitCode,
	};
	writeFileSync(path.join(dir, "meta.json"), `${JSON.stringify(meta, null, "\t")}\n`);
	writeFileSync(
		path.join(dir, "session.cast"),
		`${JSON.stringify({ version: 2, width: cols, height: rows, timestamp: Math.floor(startedAtMs / 1000) })}\n${cast.map((e) => JSON.stringify(e)).join("\n")}\n`,
	);
	term.dispose();
	if (driveError) {
		writeFileSync(path.join(dir, "DRIVER_ERROR.txt"), String(driveError));
	}
	return dir;
}
