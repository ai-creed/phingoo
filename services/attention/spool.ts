import {
	existsSync,
	mkdirSync,
	readdirSync,
	statSync,
	unlinkSync,
	watch,
	type FSWatcher,
} from "node:fs";
import { join } from "node:path";
import { readNewLines } from "../usage/incremental-reader.js";

// The spool is the whole "hook receiver endpoint": hooks append one JSON line
// per event to `<attention dir>/spool/<cli>.jsonl` (see hook-command.ts) and
// this module tails those files. A file works when the app is closed, costs
// the agent no connection attempt, needs no port, and is the same for agents
// started in any terminal.

export type SpoolEvent = {
	/** Epoch ms the hook ran (hooks only know whole seconds). */
	ts: number;
	cli: string;
	/** The CLI's own event name, as the installer registered the hook. */
	event: string;
	/** `PHINGOO_TERMINAL_SESSION_ID` of the terminal the agent runs in, if any. */
	terminalSessionId: string | null;
	cwd: string | null;
	/** The agent's own session / thread id. */
	sessionId: string | null;
	transcriptPath: string | null;
	payload: unknown;
	/** The payload hit the size cap and could not be parsed whole. */
	truncated: boolean;
};

function str(v: unknown): string | null {
	return typeof v === "string" && v.length > 0 ? v : null;
}

function field(payload: unknown, keys: readonly string[]): string | null {
	if (!payload || typeof payload !== "object") return null;
	const o = payload as Record<string, unknown>;
	for (const k of keys) {
		const v = str(o[k]);
		if (v) return v;
	}
	const props = o.properties;
	return props && props !== payload ? field(props, keys) : null;
}

const SESSION_KEYS = [
	"session_id",
	"sessionId",
	"sessionID",
	"thread-id",
	"thread_id",
];
const CWD_KEYS = ["cwd", "workspace_cwd", "directory"];
const TRANSCRIPT_KEYS = ["transcript_path", "transcriptPath"];

// A JSON string body: anything but an unescaped quote.
const JSON_STR = '((?:[^"\\\\]|\\\\.)*)';

function scrape(raw: string, keys: readonly string[]): string | null {
	for (const k of keys) {
		const m = new RegExp(`"${k}":\\s*"${JSON_STR}"`).exec(raw);
		if (!m) continue;
		try {
			return str(JSON.parse(`"${m[1]}"`));
		} catch {
			// keep looking
		}
	}
	return null;
}

/**
 * Parse one spool line. A line whose payload was cut at the size cap is not
 * valid JSON; the envelope and the routing fields are then recovered by
 * pattern so the event still counts (its payload is reduced to those fields).
 */
export function parseSpoolLine(line: string): SpoolEvent | null {
	const trimmed = line.trim();
	if (trimmed === "") return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(trimmed);
	} catch {
		parsed = null;
	}
	if (parsed && typeof parsed === "object") {
		const o = parsed as Record<string, unknown>;
		const cli = str(o.cli);
		const event = str(o.event);
		if (!cli || !event || typeof o.ts !== "number") return null;
		const payload = o.payload ?? null;
		return {
			// Hooks write seconds; plugins that have a real clock write ms.
			ts: o.ts < 1e11 ? o.ts * 1000 : o.ts,
			cli,
			event,
			terminalSessionId: str(o.tsid),
			cwd: field(payload, CWD_KEYS) ?? str(o.cwd),
			sessionId: field(payload, SESSION_KEYS) ?? str(o.sessionId),
			transcriptPath: field(payload, TRANSCRIPT_KEYS),
			payload,
			truncated: false,
		};
	}
	const head =
		/^\{"ts":(\d+),"cli":"([A-Za-z0-9._-]+)","event":"([A-Za-z0-9._-]+)","tsid":"([^"\\]*)","payload":/.exec(
			trimmed,
		);
	if (!head) return null;
	const cwd = scrape(trimmed, CWD_KEYS);
	const sessionId = scrape(trimmed, SESSION_KEYS);
	const transcriptPath = scrape(trimmed, TRANSCRIPT_KEYS);
	const toolName = scrape(trimmed, ["tool_name"]);
	return {
		ts: Number(head[1]) * 1000,
		cli: head[2],
		event: head[3],
		terminalSessionId: head[4] || null,
		cwd,
		sessionId,
		transcriptPath,
		payload: {
			hook_event_name: head[3],
			...(sessionId ? { session_id: sessionId } : {}),
			...(cwd ? { cwd } : {}),
			...(toolName ? { tool_name: toolName } : {}),
		},
		truncated: true,
	};
}

export type SpoolTailerOptions = {
	dir: string;
	onEvent: (event: SpoolEvent) => void;
	/**
	 * "end": only events written from now on (the app's live view).
	 * "start": replay what is already spooled first.
	 */
	from?: "end" | "start";
	/** Safety-net poll; fs.watch delivers within milliseconds where it works. */
	pollMs?: number;
	/** Disable fs.watch (tests drive `readOnce` themselves). */
	watch?: boolean;
};

const SPOOL_SUFFIX = ".jsonl";
const ROTATED_SUFFIX = ".jsonl.1";

/** Follows every `<cli>.jsonl` in the spool directory, across rotations. */
export class SpoolTailer {
	private readonly offsets = new Map<string, { offset: number; ino: number }>();
	private watcher: FSWatcher | null = null;
	private timer: NodeJS.Timeout | null = null;
	private started = false;

	constructor(private readonly opts: SpoolTailerOptions) {}

	start(): void {
		if (this.started) return;
		this.started = true;
		try {
			mkdirSync(this.opts.dir, { recursive: true });
		} catch {
			// read-only home: polling below simply finds nothing
		}
		if ((this.opts.from ?? "end") === "end") {
			for (const file of this.files()) {
				try {
					const st = statSync(file);
					this.offsets.set(file, { offset: st.size, ino: st.ino });
				} catch {
					// raced with a rotation; picked up from 0 on the next read
				}
			}
		}
		if (this.opts.watch !== false) {
			try {
				this.watcher = watch(this.opts.dir, () => this.readOnce());
				this.watcher.on("error", () => {
					this.watcher?.close();
					this.watcher = null;
				});
			} catch {
				this.watcher = null;
			}
		}
		const pollMs = this.opts.pollMs ?? 500;
		if (pollMs > 0) {
			this.timer = setInterval(() => this.readOnce(), pollMs);
			this.timer.unref?.();
		}
		this.readOnce();
	}

	stop(): void {
		this.started = false;
		this.watcher?.close();
		this.watcher = null;
		if (this.timer) clearInterval(this.timer);
		this.timer = null;
	}

	private files(): string[] {
		let names: string[];
		try {
			names = readdirSync(this.opts.dir);
		} catch {
			return [];
		}
		return names
			.filter((n) => n.endsWith(SPOOL_SUFFIX))
			.sort()
			.map((n) => join(this.opts.dir, n));
	}

	/** Read everything appended since the last call. Returns events delivered. */
	readOnce(): number {
		let delivered = 0;
		for (const file of this.files()) {
			const prev = this.offsets.get(file);
			let from = prev?.offset ?? 0;
			let ino: number;
			let size: number;
			try {
				const st = statSync(file);
				ino = st.ino;
				size = st.size;
			} catch {
				continue;
			}
			// The hook rotates by renaming: a new inode (or a shrunken file)
			// means the lines we had not read yet are now the tail of
			// `<cli>.jsonl.1`.
			if (prev && (ino !== prev.ino || size < from)) {
				const rotated = `${file}.1`;
				let sameFile = false;
				try {
					sameFile = statSync(rotated).ino === prev.ino;
				} catch {
					sameFile = false;
				}
				if (sameFile) {
					delivered += this.deliver(
						readNewLines(rotated, from, () => true).lines,
					);
				}
				from = 0;
			}
			const read = readNewLines(file, from, () => true);
			if (read.unreadable) continue;
			this.offsets.set(file, { offset: read.offset, ino });
			delivered += this.deliver(read.lines);
		}
		return delivered;
	}

	private deliver(lines: readonly string[]): number {
		let n = 0;
		for (const line of lines) {
			const event = parseSpoolLine(line);
			if (!event) continue;
			n++;
			try {
				this.opts.onEvent(event);
			} catch {
				// one bad consumer must not stop the tail
			}
		}
		return n;
	}
}

/**
 * Housekeeping the app runs at startup: drop rotated spool files nobody will
 * read again. The live file is bounded by the hook itself (it rotates at
 * SPOOL_ROTATE_BYTES), so the spool never holds more than two files per CLI.
 */
export function pruneSpool(
	dir: string,
	nowMs: number,
	maxAgeMs = 7 * 24 * 60 * 60 * 1000,
): string[] {
	const removed: string[] = [];
	if (!existsSync(dir)) return removed;
	for (const name of readdirSync(dir)) {
		if (!name.endsWith(ROTATED_SUFFIX)) continue;
		const full = join(dir, name);
		try {
			if (nowMs - statSync(full).mtimeMs > maxAgeMs) {
				unlinkSync(full);
				removed.push(full);
			}
		} catch {
			// already gone
		}
	}
	return removed;
}
