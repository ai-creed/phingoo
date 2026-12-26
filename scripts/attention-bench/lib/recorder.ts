import { randomUUID } from "node:crypto";
import {
	appendFileSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { Terminal } from "@xterm/headless";
import * as pty from "node-pty";
import type { CastEvent, SessionEvent, SessionMeta } from "./format.js";
import { killProcessTree } from "./kill-tree.js";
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

// Machine-wide cap on concurrent recordings. Several drivers record at once;
// past a handful of agent CLIs the box is so loaded that TUIs take seconds
// to paint and hooks arrive late, which silently corrupts the timing every
// metric depends on. A slot is a lock directory holding the owner's pid.
const SLOT_DIR =
	process.env.ATTENTION_BENCH_SLOT_DIR ??
	path.join(os.tmpdir(), "phingoo-attention-bench-slots");
const SLOTS = Number(process.env.ATTENTION_BENCH_SLOTS ?? 6);
const MAX_LOAD = Number(
	process.env.ATTENTION_BENCH_MAX_LOAD ?? os.cpus().length * 1.5,
);

function pidAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

// No one CLI may hold more than this many slots, so a long queue of one
// agent's sessions cannot starve the others.
const LANE_SLOTS = Number(process.env.ATTENTION_BENCH_LANE_SLOTS ?? 4);

function heldLanes(): string[] {
	const lanes: string[] = [];
	for (let i = 0; i < 32; i++) {
		try {
			lanes.push(
				readFileSync(path.join(SLOT_DIR, `slot-${i}`, "lane"), "utf8"),
			);
		} catch {
			// Free slot, or held by an older recorder that wrote no lane.
		}
	}
	return lanes;
}

// Real-model sessions cost money and are the only ones that count toward
// the targets, so they get the larger share; scripted lanes share the rest.
const REAL_MODEL_LANES = new Set(["claude", "codex"]);
const SCRIPTED_TOTAL = Number(process.env.ATTENTION_BENCH_SCRIPTED_SLOTS ?? 2);

function laneHasRoom(lane: string): boolean {
	const held = heldLanes();
	if (REAL_MODEL_LANES.has(lane)) {
		return held.filter((l) => l === lane).length < LANE_SLOTS;
	}
	return (
		!held.includes(lane) &&
		held.filter((l) => !REAL_MODEL_LANES.has(l)).length < SCRIPTED_TOTAL
	);
}

async function acquireSlot(lane: string): Promise<() => void> {
	mkdirSync(SLOT_DIR, { recursive: true });
	for (;;) {
		if (os.loadavg()[0] <= MAX_LOAD && laneHasRoom(lane)) {
			for (let i = 0; i < SLOTS; i++) {
				const slot = path.join(SLOT_DIR, `slot-${i}`);
				try {
					mkdirSync(slot);
					writeFileSync(path.join(slot, "pid"), String(process.pid));
					writeFileSync(path.join(slot, "lane"), lane);
					return () => rmSync(slot, { recursive: true, force: true });
				} catch {
					try {
						const pid = Number(readFileSync(path.join(slot, "pid"), "utf8"));
						if (!pidAlive(pid)) rmSync(slot, { recursive: true, force: true });
					} catch {
						// Owner is between mkdir and writing its pid; leave it.
					}
				}
			}
		}
		await new Promise((r) => setTimeout(r, 2000 + Math.random() * 3000));
	}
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

	const releaseSlot = await acquireSlot(opts.meta.cli);
	const loadAtStart = os.loadavg()[0];
	const term = new Terminal({ cols, rows, allowProposedApi: true });
	const cast: CastEvent[] = [];
	const startedAtMs = Date.now();
	const rel = () => (Date.now() - startedAtMs) / 1000;
	let exited = false;
	let exitCode: number | null = null;
	// Inherited by everything the CLI starts: how its helpers are found again
	// when the session ends, even ones that detached (see kill-tree.ts).
	const marker = `PHINGOO_ATTENTION_RECORDING=${randomUUID()}`;
	const [markerName, markerValue] = marker.split("=");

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
			[markerName]: markerValue,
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

	// The CLI's whole process tree, not just the pty child.
	const killAll = () => killProcessTree(child.pid, { envMarker: marker });
	const timeout = setTimeout(
		() => void killAll(),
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
		// Also when the CLI has exited by itself: its helpers may not have.
		await killAll();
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
	writeFileSync(
		path.join(dir, "meta.json"),
		`${JSON.stringify(meta, null, "\t")}\n`,
	);
	writeFileSync(
		path.join(dir, "session.cast"),
		`${JSON.stringify({ version: 2, width: cols, height: rows, timestamp: Math.floor(startedAtMs / 1000) })}\n${cast.map((e) => JSON.stringify(e)).join("\n")}\n`,
	);
	term.dispose();
	releaseSlot();
	appendEvent(eventsFile, {
		ts: Date.now(),
		kind: "driver",
		name: "machine-load",
		// 1-minute load averages and the CPU count they are relative to: the
		// bench skips sessions recorded on an overloaded host (`--max-load`).
		data: {
			atStart: loadAtStart,
			atEnd: os.loadavg()[0],
			cpus: os.cpus().length,
		},
	});
	if (driveError) {
		writeFileSync(path.join(dir, "DRIVER_ERROR.txt"), String(driveError));
	}
	return dir;
}
