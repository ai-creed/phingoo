import {
	AgentStateDetector,
	adapterById,
	frameFromBuffer,
	genericAdapter,
	resolveAdapter,
	type AgentAdapter,
	type AgentRunState,
	type AgentRunVerdict,
	type AgentSignal,
	type BufferLike,
} from "./detector/index.js";

// Main-process host of the attention detector (spec
// docs/superpowers/specs/2026-12-25-attention-detector-design.md).
//
// One `AgentStateDetector` per agent terminal session. The service owns WHEN
// the pure core runs: it samples a session's headless mirror at most once per
// `sampleIntervalMs` after output, wakes for pending settle deadlines, and is
// otherwise idle — a silent session holds no timer, and a session that is not
// an agent is never tracked at all (its output costs one Map lookup).
//
// Electron-agnostic: mirrors, the clock and timers are injected.

/** The slice of `PtyMirror` the detector reads. */
export type AttentionMirror = {
	readonly cols: number;
	readonly rows: number;
	readonly altScreen: boolean;
	readonly buffer: BufferLike;
};

export type AttentionTrackedSession = {
	terminalSessionId: string;
	/** Command the process was launched with, when known. */
	command: string | null;
	/** Process label / terminal title. */
	label: string | null;
	/** Provider id from the app's provider detection ("claude", "codex", ...). */
	provider: string | null;
	worktreeId: string | null;
	cwd: string | null;
};

/** Where a normalized hook/transcript signal should land. */
export type AttentionSignalTarget =
	| { terminalSessionId: string }
	| { cwd: string };

export type AttentionSignalResult =
	| { delivered: true; to: "session" | "external"; key: string }
	| { delivered: false; reason: "unknown-session" | "ambiguous-cwd" };

/**
 * What the hook receiver (and any other signal source) calls. A signal that
 * names a terminal session goes to that session; one that only knows a
 * working directory goes to the single tracked agent session running there,
 * or — when no pty session matches — to an "external" session keyed by cwd
 * (an agent the app did not spawn).
 */
export interface AttentionSignalSink {
	pushSignal(
		target: AttentionSignalTarget,
		signal: AgentSignal,
		options?: { adapterId?: string },
	): AttentionSignalResult;
}

export type AttentionVerdictChange = {
	/** Stable key: the terminal session id, or `cwd:<path>` for externals. */
	key: string;
	terminalSessionId: string | null;
	cwd: string | null;
	worktreeId: string | null;
	adapterId: string;
	provider: string | null;
	verdict: AgentRunVerdict;
	previousState: AgentRunState;
	/**
	 * True once this session has been seen working or waiting. A `done`
	 * verdict without it is an agent sitting at its first prompt, not a
	 * finished turn.
	 */
	hadTurn: boolean;
};

export type AttentionTimerHandle = unknown;

export type AttentionDetectorServiceDeps = {
	getMirror(terminalSessionId: string): AttentionMirror | undefined;
	now?: () => number;
	setTimer?: (fn: () => void, delayMs: number) => AttentionTimerHandle;
	clearTimer?: (handle: AttentionTimerHandle) => void;
	sampleIntervalMs?: number;
	enabled?: boolean;
};

export const DEFAULT_SAMPLE_INTERVAL_MS = 100;

type Session = {
	key: string;
	meta: AttentionTrackedSession;
	external: boolean;
	detector: AgentStateDetector;
	hadTurn: boolean;
	/** Last verdict handed to listeners (state + detail), or null. */
	emittedState: AgentRunState;
	emittedDetail: string | null;
	sampleDueAt: number | null;
	lastPolledAt: number;
	timer: AttentionTimerHandle | null;
	timerAt: number | null;
};

function normalizeCwd(path: string): string {
	const trimmed = path.replace(/[/\\]+$/, "");
	return trimmed === "" ? path : trimmed;
}

function isInside(child: string, parent: string): boolean {
	if (child === parent) return true;
	return child.startsWith(`${parent}/`) || child.startsWith(`${parent}\\`);
}

function pickAdapter(meta: AttentionTrackedSession): AgentAdapter {
	const byCommand = resolveAdapter(meta.command, meta.label);
	if (byCommand !== genericAdapter) return byCommand;
	// e.g. `whisper collab mount claude`: the binary is not the agent, but the
	// app's provider detection already identified it.
	return (meta.provider && adapterById(meta.provider)) || genericAdapter;
}

export class AttentionDetectorService implements AttentionSignalSink {
	private readonly sessions = new Map<string, Session>();
	private readonly listeners = new Set<(c: AttentionVerdictChange) => void>();
	private readonly getMirror: AttentionDetectorServiceDeps["getMirror"];
	private readonly now: () => number;
	private readonly setTimer: NonNullable<
		AttentionDetectorServiceDeps["setTimer"]
	>;
	private readonly clearTimer: NonNullable<
		AttentionDetectorServiceDeps["clearTimer"]
	>;
	private readonly sampleIntervalMs: number;
	private enabled: boolean;
	private disposed = false;

	constructor(deps: AttentionDetectorServiceDeps) {
		this.getMirror = deps.getMirror;
		this.now = deps.now ?? (() => Date.now());
		this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
		this.clearTimer =
			deps.clearTimer ??
			((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
		this.sampleIntervalMs = deps.sampleIntervalMs ?? DEFAULT_SAMPLE_INTERVAL_MS;
		this.enabled = deps.enabled ?? true;
	}

	onVerdict(listener: (change: AttentionVerdictChange) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	isEnabled(): boolean {
		return this.enabled;
	}

	/** Number of sessions holding a detector (pty + external). */
	get size(): number {
		return this.sessions.size;
	}

	/** Number of sessions that currently hold a timer. For tests/diagnostics. */
	get pendingTimers(): number {
		let n = 0;
		for (const s of this.sessions.values()) if (s.timer !== null) n++;
		return n;
	}

	current(key: string): AgentRunVerdict | null {
		return this.sessions.get(key)?.detector.current() ?? null;
	}

	/** Current verdict plus what a late subscriber needs to catch up. */
	snapshot(
		key: string,
	): { verdict: AgentRunVerdict; hadTurn: boolean; adapterId: string } | null {
		const session = this.sessions.get(key);
		if (!session) return null;
		return {
			verdict: session.detector.current(),
			hadTurn: session.hadTurn,
			adapterId: session.detector.adapter.id,
		};
	}

	// -----------------------------------------------------------------------
	// Tracking
	// -----------------------------------------------------------------------

	/**
	 * Start (or refresh) detection for an agent terminal session. Idempotent.
	 * The adapter is sticky: it is only re-resolved while the session still
	 * runs on the generic fallback (a real adapter always beats it), so a title
	 * the agent rewrites mid-run cannot swap one CLI's reader for another's.
	 */
	track(meta: AttentionTrackedSession): void {
		if (this.disposed) return;
		const existing = this.sessions.get(meta.terminalSessionId);
		if (existing) {
			existing.meta = {
				...meta,
				cwd: meta.cwd ?? existing.meta.cwd,
				worktreeId: meta.worktreeId ?? existing.meta.worktreeId,
			};
			if (existing.detector.adapter === genericAdapter) {
				const next = pickAdapter(existing.meta);
				if (next !== genericAdapter) {
					existing.detector = new AgentStateDetector(next, this.now());
					this.requestSample(existing, 0);
				}
			}
			return;
		}
		const session = this.createSession(
			meta.terminalSessionId,
			meta,
			false,
			pickAdapter(meta),
		);
		// The screen may already show the agent (detection lags the launch):
		// read it once now rather than waiting for the next byte.
		this.requestSample(session, 0);
	}

	isTracked(terminalSessionId: string): boolean {
		return this.sessions.has(terminalSessionId);
	}

	trackedSessionIds(): string[] {
		return [...this.sessions.values()]
			.filter((s) => !s.external)
			.map((s) => s.key);
	}

	/** Stop detection for a session (process closed, no longer an agent). */
	untrack(key: string): void {
		const session = this.sessions.get(key);
		if (!session) return;
		this.cancelTimer(session);
		this.sessions.delete(key);
		// Tell listeners the detector no longer vouches for this session, so
		// the renderer drops its reason and the badge count stays right.
		if (session.emittedState !== "unknown") this.emitReset(session);
	}

	// -----------------------------------------------------------------------
	// Inputs from the terminal service
	// -----------------------------------------------------------------------

	/** Output arrived: schedule one coalesced sample. O(1) for non-agents. */
	noteOutput(terminalSessionId: string): void {
		const session = this.sessions.get(terminalSessionId);
		if (!session) return;
		this.requestSample(session, this.sampleIntervalMs);
	}

	/** The viewport was resized: the screen reflowed, read it again. */
	noteResize(terminalSessionId: string): void {
		this.noteOutput(terminalSessionId);
	}

	/** The pty exited. Emits the lifecycle verdict and stops tracking. */
	noteExit(terminalSessionId: string, exitCode: number | null): void {
		const session = this.sessions.get(terminalSessionId);
		if (!session) return;
		this.cancelTimer(session);
		this.sessions.delete(terminalSessionId);
		if (!this.enabled) return;
		session.detector.pushExit(exitCode, this.now());
		this.emitIfChanged(session);
	}

	// -----------------------------------------------------------------------
	// Signals (hooks, transcripts)
	// -----------------------------------------------------------------------

	pushSignal(
		target: AttentionSignalTarget,
		signal: AgentSignal,
		options?: { adapterId?: string },
	): AttentionSignalResult {
		if (this.disposed) return { delivered: false, reason: "unknown-session" };
		let session: Session | undefined;
		let to: "session" | "external" = "session";
		if ("terminalSessionId" in target) {
			session = this.sessions.get(target.terminalSessionId);
			if (!session) return { delivered: false, reason: "unknown-session" };
		} else {
			const cwd = normalizeCwd(target.cwd);
			const match = this.matchByCwd(cwd);
			if (match === "ambiguous") {
				return { delivered: false, reason: "ambiguous-cwd" };
			}
			session = match ?? undefined;
			if (!session) {
				to = "external";
				const key = `cwd:${cwd}`;
				session = this.sessions.get(key);
				if (!session) {
					if (signal.kind === "session-end") {
						return { delivered: false, reason: "unknown-session" };
					}
					session = this.createSession(
						key,
						{
							terminalSessionId: key,
							command: null,
							label: null,
							provider: options?.adapterId ?? null,
							worktreeId: null,
							cwd,
						},
						true,
						(options?.adapterId && adapterById(options.adapterId)) ||
							genericAdapter,
					);
				}
			} else if (session.external) {
				to = "external";
			}
		}
		const key = session.key;
		if (this.enabled) {
			session.detector.pushSignal(signal);
			this.emitIfChanged(session);
			this.arm(session);
		}
		// An external session has no pty exit to end it; its own session-end
		// signal does.
		if (session.external && signal.kind === "session-end") this.untrack(key);
		return { delivered: true, to, key };
	}

	// -----------------------------------------------------------------------
	// Enable / disable (settings: attention.detector)
	// -----------------------------------------------------------------------

	setEnabled(enabled: boolean): void {
		if (this.enabled === enabled) return;
		this.enabled = enabled;
		if (!enabled) {
			for (const session of this.sessions.values()) {
				this.cancelTimer(session);
				session.sampleDueAt = null;
				if (session.emittedState !== "unknown") this.emitReset(session);
				// Start clean if the detector is switched back on.
				session.detector = new AgentStateDetector(
					session.detector.adapter,
					this.now(),
				);
				session.hadTurn = false;
			}
			return;
		}
		for (const session of this.sessions.values()) {
			if (!session.external) this.requestSample(session, 0);
		}
	}

	dispose(): void {
		this.disposed = true;
		for (const session of this.sessions.values()) this.cancelTimer(session);
		this.sessions.clear();
		this.listeners.clear();
	}

	// -----------------------------------------------------------------------
	// Internals
	// -----------------------------------------------------------------------

	private createSession(
		key: string,
		meta: AttentionTrackedSession,
		external: boolean,
		adapter: AgentAdapter,
	): Session {
		const session: Session = {
			key,
			meta,
			external,
			detector: new AgentStateDetector(adapter, this.now()),
			hadTurn: false,
			emittedState: "unknown",
			emittedDetail: null,
			sampleDueAt: null,
			lastPolledAt: Number.NEGATIVE_INFINITY,
			timer: null,
			timerAt: null,
		};
		this.sessions.set(key, session);
		return session;
	}

	/** The one tracked pty agent session whose cwd contains `cwd`, if unique. */
	private matchByCwd(cwd: string): Session | "ambiguous" | null {
		let best: Session | null = null;
		let bestLength = -1;
		let tie = false;
		for (const session of this.sessions.values()) {
			if (session.external || !session.meta.cwd) continue;
			const sessionCwd = normalizeCwd(session.meta.cwd);
			if (!isInside(cwd, sessionCwd)) continue;
			if (sessionCwd.length > bestLength) {
				best = session;
				bestLength = sessionCwd.length;
				tie = false;
			} else if (sessionCwd.length === bestLength) {
				tie = true;
			}
		}
		if (best && tie) return "ambiguous";
		return best;
	}

	private requestSample(session: Session, delayMs: number): void {
		if (!this.enabled || this.disposed || session.external) return;
		// Coalesce: a sample that is already pending covers this output too.
		if (session.sampleDueAt !== null) return;
		session.sampleDueAt = this.now() + delayMs;
		this.arm(session);
	}

	private cancelTimer(session: Session): void {
		if (session.timer !== null) this.clearTimer(session.timer);
		session.timer = null;
		session.timerAt = null;
	}

	/** Keep exactly one timer per session, at the earliest thing it waits on. */
	private arm(session: Session): void {
		if (!this.enabled || this.disposed || !this.sessions.has(session.key)) {
			return;
		}
		let due = session.sampleDueAt;
		const deadline = session.detector.nextDeadline();
		// A deadline at or before the last poll was already given its chance.
		if (deadline !== null && deadline > session.lastPolledAt) {
			due = due === null ? deadline : Math.min(due, deadline);
		}
		if (due === null) {
			this.cancelTimer(session);
			return;
		}
		if (session.timer !== null && session.timerAt === due) return;
		this.cancelTimer(session);
		session.timerAt = due;
		session.timer = this.setTimer(
			() => this.wake(session),
			Math.max(0, due - this.now()),
		);
	}

	private wake(session: Session): void {
		session.timer = null;
		session.timerAt = null;
		if (!this.enabled || this.disposed || !this.sessions.has(session.key)) {
			return;
		}
		const now = this.now();
		if (session.sampleDueAt !== null && session.sampleDueAt <= now) {
			session.sampleDueAt = null;
			this.sample(session, now);
		} else {
			session.detector.poll(now);
		}
		session.lastPolledAt = now;
		this.emitIfChanged(session);
		this.arm(session);
	}

	private sample(session: Session, now: number): void {
		// Looked up every time, so a replaced mirror is picked up on the next
		// sample and a disposed one simply stops producing frames.
		const mirror = this.getMirror(session.key);
		if (!mirror) {
			session.detector.poll(now);
			return;
		}
		try {
			const frame = frameFromBuffer(
				mirror.buffer,
				{ cols: mirror.cols, rows: mirror.rows },
				{ title: session.meta.label, altScreen: mirror.altScreen },
			);
			session.detector.pushFrame(frame, now);
		} catch {
			// A mirror disposed between lookup and read: no frame this round.
			session.detector.poll(now);
		}
	}

	private emitIfChanged(session: Session): void {
		const verdict = session.detector.current();
		if (verdict.state === "working" || verdict.state === "waiting") {
			session.hadTurn = true;
		}
		if (
			verdict.state === session.emittedState &&
			verdict.detail === session.emittedDetail
		) {
			return;
		}
		const previousState = session.emittedState;
		session.emittedState = verdict.state;
		session.emittedDetail = verdict.detail;
		this.emit(session, verdict, previousState);
	}

	/** Emit an `unknown` verdict: the detector withdraws its opinion. */
	private emitReset(session: Session): void {
		const previousState = session.emittedState;
		session.emittedState = "unknown";
		session.emittedDetail = null;
		this.emit(
			session,
			{
				state: "unknown",
				since: this.now(),
				source: "none",
				rule: "none",
				detail: null,
			},
			previousState,
		);
	}

	private emit(
		session: Session,
		verdict: AgentRunVerdict,
		previousState: AgentRunState,
	): void {
		const change: AttentionVerdictChange = {
			key: session.key,
			terminalSessionId: session.external ? null : session.key,
			cwd: session.meta.cwd,
			worktreeId: session.meta.worktreeId,
			adapterId: session.detector.adapter.id,
			provider: session.meta.provider,
			verdict,
			previousState,
			hadTurn: session.hadTurn,
		};
		for (const listener of [...this.listeners]) listener(change);
	}
}
