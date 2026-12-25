import { closeSync, openSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename } from "node:path";
import type { AgentRunState } from "../../shared/models/agent-run-state.js";
import { sessionIdFromCodexFile } from "../usage/codex-source.js";
import { readNewLines } from "../usage/incremental-reader.js";
import { claudeDriver } from "../usage/providers/claude.js";
import { codexDriver } from "../usage/providers/codex.js";
import { listJsonlFiles } from "../usage/scanner.js";
import { adapterById, genericAdapter } from "./detector/adapters/index.js";
import { AgentStateDetector } from "./detector/detector.js";
import type { AgentRunVerdict, AgentSignal } from "./detector/types.js";
import type { ReceivedHookEvent } from "./hook-receiver.js";
import {
	TRANSCRIPT_PARSERS,
	type TranscriptParser,
} from "./transcript/index.js";

// Agent sessions running on this machine OUTSIDE Phingoo's own terminals:
// found from spooled hook events (any CLI with hooks installed) and from the
// transcript files the usage scanner already knows how to locate (Claude
// Code, Codex). No screen is available for these, so their state comes from
// signals only — see the known limits in `transcript/*.ts`: without hooks, a
// permission prompt is invisible until it has been answered.

export type ExternalSession = {
	/** `<cli>:<agent session id>`, or `<cli>:cwd:<path>` when the CLI has no id. */
	key: string;
	cli: string;
	sessionId: string | null;
	cwd: string | null;
	transcriptPath: string | null;
	verdict: AgentRunVerdict;
	/** Epoch ms of the newest signal. */
	lastEventAt: number;
	seenVia: { hook: boolean; transcript: boolean };
};

export type ExternalSessionChange = {
	session: ExternalSession;
	previous: AgentRunState | null;
	/** True when the session was dropped (ended or went stale). */
	removed: boolean;
};

export type ExternalSessionWatcherOptions = {
	home?: string;
	now?: () => number;
	/** Transcript roots per CLI; defaults to the usage scanner's. */
	roots?: Readonly<Record<string, readonly string[]>>;
	/** Sessions the app runs in its own terminals are not "external". */
	isOwned?: (s: {
		cli: string;
		sessionId: string | null;
		cwd: string | null;
	}) => boolean;
	onChange?: (change: ExternalSessionChange) => void;
	/** A transcript untouched for this long is not a running session. */
	activeWindowMs?: number;
	/** Drop a session that has been silent this long (a killed agent says nothing). */
	staleMs?: number;
	discoverMs?: number;
	pollMs?: number;
};

type Tracked = ExternalSession & { detector: AgentStateDetector };

type TailedFile = {
	cli: string;
	parser: TranscriptParser;
	offset: number;
	sessionId: string | null;
	cwd: string | null;
};

const REPLAY_BYTES = 256 * 1024;

/** First line of a file (bounded): Codex keeps id + cwd in its session_meta. */
function readHeadLine(file: string, maxBytes = REPLAY_BYTES): string | null {
	let fd: number;
	try {
		fd = openSync(file, "r");
	} catch {
		return null;
	}
	try {
		const buf = Buffer.allocUnsafe(maxBytes);
		const n = readSync(fd, buf, 0, maxBytes, 0);
		const text = buf.subarray(0, n).toString("utf8");
		const nl = text.indexOf("\n");
		return nl === -1 ? null : text.slice(0, nl);
	} finally {
		closeSync(fd);
	}
}

export class ExternalSessionWatcher {
	private readonly now: () => number;
	private readonly roots: Readonly<Record<string, readonly string[]>>;
	private readonly tracked = new Map<string, Tracked>();
	private readonly files = new Map<string, TailedFile>();
	private readonly owned = new Set<string>();
	private readonly activeWindowMs: number;
	private readonly staleMs: number;
	private discoverTimer: NodeJS.Timeout | null = null;
	private pollTimer: NodeJS.Timeout | null = null;

	constructor(private readonly opts: ExternalSessionWatcherOptions = {}) {
		this.now = opts.now ?? Date.now;
		const home = opts.home ?? homedir();
		this.roots = opts.roots ?? {
			claude: claudeDriver.roots(home),
			codex: codexDriver.roots(home),
		};
		this.activeWindowMs = opts.activeWindowMs ?? 10 * 60 * 1000;
		this.staleMs = opts.staleMs ?? 30 * 60 * 1000;
	}

	start(): void {
		if (this.pollTimer) return;
		this.discover();
		this.discoverTimer = setInterval(
			() => this.discover(),
			this.opts.discoverMs ?? 10_000,
		);
		this.pollTimer = setInterval(() => this.poll(), this.opts.pollMs ?? 500);
		this.discoverTimer.unref?.();
		this.pollTimer.unref?.();
	}

	stop(): void {
		if (this.discoverTimer) clearInterval(this.discoverTimer);
		if (this.pollTimer) clearInterval(this.pollTimer);
		this.discoverTimer = null;
		this.pollTimer = null;
	}

	sessions(): ExternalSession[] {
		return [...this.tracked.values()].map(({ detector: _d, ...s }) => s);
	}

	/** One full pass: find active transcripts, read what is new, expire. */
	scanOnce(): void {
		this.discover();
		this.poll();
	}

	// ---------------------------------------------------------------------
	// Hook events (fed by the HookReceiver's onEvent)
	// ---------------------------------------------------------------------

	ingestHook(received: ReceivedHookEvent): void {
		const { event, signal } = received;
		const key = this.keyFor(event.cli, event.sessionId, event.cwd);
		if (!key) return;
		// Delivered to one of the app's own pty sessions: not external, and
		// neither is the transcript the same agent is writing.
		const inApp =
			received.result?.delivered === true && received.result.to === "session";
		if (inApp || this.isOwned(event.cli, event.sessionId, event.cwd)) {
			this.owned.add(key);
			this.remove(key);
			return;
		}
		if (!signal) return;
		this.push(key, event.cli, event.sessionId, event.cwd, signal, "hook");
		const t = this.tracked.get(key);
		if (t && event.transcriptPath && !t.transcriptPath) {
			t.transcriptPath = event.transcriptPath;
		}
	}

	// ---------------------------------------------------------------------
	// Transcripts
	// ---------------------------------------------------------------------

	private discover(): void {
		const now = this.now();
		for (const [cli, roots] of Object.entries(this.roots)) {
			const parser = TRANSCRIPT_PARSERS[cli];
			if (!parser) continue;
			for (const root of roots) {
				for (const file of listJsonlFiles(root)) {
					if (this.files.has(file)) continue;
					let st;
					try {
						st = statSync(file);
					} catch {
						continue;
					}
					if (now - st.mtimeMs > this.activeWindowMs) continue;
					this.files.set(file, this.openTail(cli, parser, file, st.size));
				}
			}
		}
	}

	private openTail(
		cli: string,
		parser: TranscriptParser,
		file: string,
		size: number,
	): TailedFile {
		const tail: TailedFile = {
			cli,
			parser,
			// Replay the recent past so the state at discovery is the real
			// one, not "unknown until the next event".
			offset: Math.max(0, size - REPLAY_BYTES),
			sessionId: null,
			cwd: null,
		};
		if (cli === "codex") {
			tail.sessionId = sessionIdFromCodexFile(basename(file)) || null;
			const head = readHeadLine(file);
			const meta = head ? parser.parse(head) : null;
			if (meta?.cwd) tail.cwd = meta.cwd;
			if (meta?.sessionId) tail.sessionId = meta.sessionId;
		} else {
			tail.sessionId = basename(file).replace(/\.jsonl$/, "") || null;
		}
		return tail;
	}

	private poll(): void {
		const now = this.now();
		for (const [file, tail] of this.files) {
			// A replay window that starts mid-file starts mid-line: that first
			// fragment never parses, which is what we want.
			const read = readNewLines(file, tail.offset, tail.parser.keep);
			if (read.unreadable) {
				this.files.delete(file);
				continue;
			}
			tail.offset = read.offset;
			for (const line of read.lines) {
				const entry = tail.parser.parse(line);
				if (!entry) continue;
				if (entry.cwd) tail.cwd = entry.cwd;
				if (entry.sessionId) tail.sessionId = entry.sessionId;
				if (!entry.signal) continue;
				const key = this.keyFor(tail.cli, tail.sessionId, tail.cwd);
				if (!key || this.owned.has(key)) continue;
				if (this.isOwned(tail.cli, tail.sessionId, tail.cwd)) {
					this.owned.add(key);
					this.remove(key);
					continue;
				}
				this.push(
					key,
					tail.cli,
					tail.sessionId,
					tail.cwd,
					entry.signal,
					"transcript",
				);
				const t = this.tracked.get(key);
				if (t) t.transcriptPath = file;
			}
		}
		for (const [key, t] of this.tracked) {
			if (now - t.lastEventAt > this.staleMs) this.remove(key);
		}
		for (const [file, tail] of this.files) {
			const key = this.keyFor(tail.cli, tail.sessionId, tail.cwd);
			if (key && this.tracked.has(key)) continue;
			let mtime = 0;
			try {
				mtime = statSync(file).mtimeMs;
			} catch {
				// gone
			}
			if (now - mtime > this.activeWindowMs) this.files.delete(file);
		}
	}

	// ---------------------------------------------------------------------

	private keyFor(
		cli: string,
		sessionId: string | null,
		cwd: string | null,
	): string | null {
		if (sessionId) return `${cli}:${sessionId}`;
		return cwd ? `${cli}:cwd:${cwd}` : null;
	}

	private isOwned(
		cli: string,
		sessionId: string | null,
		cwd: string | null,
	): boolean {
		return this.opts.isOwned?.({ cli, sessionId, cwd }) ?? false;
	}

	private push(
		key: string,
		cli: string,
		sessionId: string | null,
		cwd: string | null,
		signal: AgentSignal,
		via: "hook" | "transcript",
	): void {
		let t = this.tracked.get(key);
		if (!t) {
			if (signal.kind === "session-end") return;
			// A replayed transcript of a session that ended long ago is history.
			if (this.now() - signal.at > this.staleMs) return;
			const detector = new AgentStateDetector(
				adapterById(cli) ?? genericAdapter,
				signal.at,
			);
			t = {
				key,
				cli,
				sessionId,
				cwd,
				transcriptPath: null,
				verdict: detector.current(),
				lastEventAt: signal.at,
				seenVia: { hook: false, transcript: false },
				detector,
			};
			this.tracked.set(key, t);
		}
		// The two sources report the same moments twice, a little apart. An
		// older report must not undo a newer one.
		if (signal.at < t.lastEventAt) {
			t.seenVia[via] = true;
			return;
		}
		t.seenVia[via] = true;
		t.lastEventAt = signal.at;
		if (cwd && !t.cwd) t.cwd = cwd;
		const previous = t.verdict.state;
		t.verdict = t.detector.pushSignal(signal);
		if (signal.kind === "session-end") {
			this.remove(key);
			return;
		}
		if (t.verdict.state !== previous) this.emit(t, previous, false);
	}

	private remove(key: string): void {
		const t = this.tracked.get(key);
		if (!t) return;
		this.tracked.delete(key);
		this.emit(t, t.verdict.state, true);
	}

	private emit(
		t: Tracked,
		previous: AgentRunState | null,
		removed: boolean,
	): void {
		const { detector: _d, ...session } = t;
		try {
			this.opts.onChange?.({ session, previous, removed });
		} catch {
			// a listener must not break the watcher
		}
	}
}
