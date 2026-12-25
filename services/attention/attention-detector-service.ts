import {
	AgentStateDetector,
	TerminalStateReader,
	adapterById,
	frameFromBuffer,
	genericAdapter,
	resolveAdapter,
	type AgentAdapter,
	type AgentRunState,
	type AgentRunVerdict,
	type AgentSignal,
	type BufferLike,
	type ScreenReading,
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

/**
 * Where adapters come from. The default is the app's registry
 * (`detector/adapters/index.ts`); tests of the service's own mechanics pass
 * stand-ins so they do not depend on any one CLI's screen rules. `resolve`
 * returns `genericAdapter` when nothing matches.
 */
export type AttentionAdapterSource = {
	resolve(command: string | null, title: string | null): AgentAdapter;
	byId(id: string): AgentAdapter | null;
};

const REGISTRY_ADAPTERS: AttentionAdapterSource = {
	resolve: resolveAdapter,
	byId: adapterById,
};

export type AttentionDetectorServiceDeps = {
	getMirror(terminalSessionId: string): AttentionMirror | undefined;
	now?: () => number;
	setTimer?: (fn: () => void, delayMs: number) => AttentionTimerHandle;
	clearTimer?: (handle: AttentionTimerHandle) => void;
	sampleIntervalMs?: number;
	enabled?: boolean;
	adapters?: AttentionAdapterSource;
	/**
	 * How long a tracked session's screen may read `unknown` without a break,
	 * while a verdict stands, before the service withdraws that verdict ("the
	 * agent left" — see `trackUnknownRun`). 0 disables the rule.
	 */
	unknownWithdrawMs?: number;
	/**
	 * Whether a cwd-routed signal that matches no pty session creates an
	 * "external" session here (default true: the standalone notifier). The app
	 * passes false — there the `ExternalSessionWatcher` owns external sessions
	 * (it also sees transcripts and expires silent ones), and tracking them
	 * twice would notify twice.
	 */
	externalSessions?: boolean;
};

export const DEFAULT_SAMPLE_INTERVAL_MS = 100;
export const DEFAULT_UNKNOWN_WITHDRAW_MS = 10_000;

type Session = {
	key: string;
	meta: AttentionTrackedSession;
	external: boolean;
	/** The real adapter; `detector` runs on a recording wrapper of it. */
	adapter: AgentAdapter;
	detector: AgentStateDetector;
	/** Reads this terminal's own state reports (OSC 7501) in order. */
	terminalState: TerminalStateReader;
	/** What the adapter made of the most recent frame; null before any. */
	lastReading: ScreenReading | null;
	/**
	 * Start of the current unbroken run of `unknown` screen readings while a
	 * verdict stands, or null. See `trackUnknownRun`.
	 */
	unknownSince: number | null;
	/**
	 * True once the adapter has recognized a screen of this agent. Only then
	 * does a screen that reads `unknown` mean anything: an agent the adapter
	 * cannot read at all (hooks only) must not be withdrawn for it.
	 */
	screenRecognized: boolean;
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
	private readonly unknownWithdrawMs: number;
	private readonly externalSessions: boolean;
	private readonly adapters: AttentionAdapterSource;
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
		this.unknownWithdrawMs =
			deps.unknownWithdrawMs ?? DEFAULT_UNKNOWN_WITHDRAW_MS;
		this.externalSessions = deps.externalSessions ?? true;
		this.adapters = deps.adapters ?? REGISTRY_ADAPTERS;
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
			adapterId: session.adapter.id,
		};
	}

	/**
	 * True when one of the app's own agent terminals plausibly IS the agent an
	 * outside source (a transcript file, a hook without a terminal id) reports
	 * from `cwd`: a tracked pty session whose working directory contains it
	 * and, when both sides know it, runs the same CLI. Used to keep such a
	 * session from also being listed as "external".
	 */
	ownsAgentAt(cwd: string, adapterId?: string | null): boolean {
		const target = normalizeCwd(cwd);
		for (const session of this.sessions.values()) {
			if (session.external || !session.meta.cwd) continue;
			if (!isInside(target, normalizeCwd(session.meta.cwd))) continue;
			if (
				adapterId &&
				session.adapter !== genericAdapter &&
				session.adapter.id !== adapterId
			) {
				continue;
			}
			return true;
		}
		return false;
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
			if (existing.adapter === genericAdapter) {
				const next = this.pickAdapter(existing.meta);
				if (next !== genericAdapter) {
					existing.adapter = next;
					this.resetDetector(existing);
					this.requestSample(existing, 0);
				}
			}
			return;
		}
		const session = this.createSession(
			meta.terminalSessionId,
			meta,
			false,
			this.pickAdapter(meta),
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

	/**
	 * The program in the terminal reported its own run state (OSC 7501 body,
	 * as the pty mirror's parser read it). Zero-token and needs no plugin;
	 * fused like any other signal, after the core's hold time. Ignored for
	 * sessions that are not tracked agents.
	 */
	noteTerminalState(terminalSessionId: string, payload: string): void {
		const session = this.sessions.get(terminalSessionId);
		if (!session || session.external || !this.enabled || this.disposed) {
			return;
		}
		const signal = session.terminalState.push(payload, this.now());
		if (!signal) return;
		this.applySignal(session, signal);
		this.arm(session);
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
			const match = this.matchByCwd(cwd, options?.adapterId);
			if (match === "ambiguous") {
				return { delivered: false, reason: "ambiguous-cwd" };
			}
			session = match ?? undefined;
			if (!session && !this.externalSessions) {
				return { delivered: false, reason: "unknown-session" };
			}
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
						(options?.adapterId && this.adapters.byId(options.adapterId)) ||
							genericAdapter,
					);
				}
			} else if (session.external) {
				to = "external";
			}
		}
		const key = session.key;
		if (this.enabled) {
			if (!session.external && signal.kind === "session-end") {
				// The agent itself says it is gone (quit, /clear, logout) while
				// its shell lives on: stop vouching for what it last showed. A
				// new agent in the same terminal starts from a clean detector.
				this.withdraw(session);
			} else {
				this.applySignal(session, signal);
			}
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
				// Start clean if the detector is switched back on.
				this.withdraw(session);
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

	private pickAdapter(meta: AttentionTrackedSession): AgentAdapter {
		const byCommand = this.adapters.resolve(meta.command, meta.label);
		if (byCommand !== genericAdapter) return byCommand;
		// e.g. `whisper collab mount claude`: the binary is not the agent, but
		// the app's provider detection already identified it.
		return (
			(meta.provider && this.adapters.byId(meta.provider)) || genericAdapter
		);
	}

	private applySignal(session: Session, signal: AgentSignal): void {
		session.detector.pushSignal(signal);
		// A signal proves the agent is alive whatever the screen reads.
		if (session.unknownSince !== null) session.unknownSince = this.now();
		this.emitIfChanged(session);
	}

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
			adapter,
			// Replaced just below; the wrapper needs the session object.
			detector: new AgentStateDetector(adapter, this.now()),
			terminalState: new TerminalStateReader(),
			lastReading: null,
			unknownSince: null,
			screenRecognized: false,
			hadTurn: false,
			emittedState: "unknown",
			emittedDetail: null,
			sampleDueAt: null,
			lastPolledAt: Number.NEGATIVE_INFINITY,
			timer: null,
			timerAt: null,
		};
		this.resetDetector(session);
		this.sessions.set(key, session);
		return session;
	}

	/**
	 * Give the session a fresh core. The core runs on a thin wrapper of the
	 * adapter that records each screen reading, so the service can see "the
	 * adapter recognizes nothing here" (which the core, by design, swallows:
	 * `unknown` never displaces a known state) without reading a frame twice.
	 */
	private resetDetector(session: Session): void {
		const adapter = session.adapter;
		// Spread, not field by field: every flag of the adapter that the core
		// reads (`waitingOnlyAfterWork`, and whatever comes later) must reach it.
		const recording: AgentAdapter = {
			...adapter,
			readScreen: (frame) => {
				const reading = adapter.readScreen(frame);
				session.lastReading = reading;
				if (reading.state !== "unknown") session.screenRecognized = true;
				return reading;
			},
		};
		session.detector = new AgentStateDetector(recording, this.now());
		session.terminalState.reset();
		session.lastReading = null;
		session.unknownSince = null;
		session.screenRecognized = false;
		session.hadTurn = false;
	}

	/**
	 * Stop vouching for a session that stays tracked: emit the `unknown`
	 * verdict (the renderer's legacy path resumes, the badge drops it) and
	 * start over with a clean core, so nothing of the agent that left leaks
	 * into whatever runs in that terminal next.
	 */
	private withdraw(session: Session): void {
		if (session.emittedState !== "unknown") this.emitReset(session);
		this.resetDetector(session);
	}

	/**
	 * "The agent left" rule. A pty is a login shell: when the agent CLI quits,
	 * the shell prompt comes back, the adapter reads `unknown`, and the core
	 * keeps the last verdict for ever. So: once a verdict stands, the adapter
	 * has shown it can read this agent's screens, and the screen has then read
	 * `unknown` at every sample for `unknownWithdrawMs`, the verdict is
	 * withdrawn. The run starts at the first unknown sample (which only output
	 * produces); a recognized frame ends it and a hook/transcript signal
	 * restarts its clock. At the deadline the screen is read once more — a
	 * silent shell prompt produces no further output to sample — via the
	 * session's single timer; a session with nothing to withdraw holds none.
	 */
	private trackUnknownRun(session: Session, now: number): void {
		if (this.unknownWithdrawMs <= 0) return;
		const standing = session.detector.current().state !== "unknown";
		if (
			!standing ||
			!session.screenRecognized ||
			session.lastReading?.state !== "unknown"
		) {
			session.unknownSince = null;
			return;
		}
		if (session.unknownSince === null) {
			session.unknownSince = now;
			return;
		}
		if (now - session.unknownSince >= this.unknownWithdrawMs) {
			this.withdraw(session);
		}
	}

	/**
	 * The one tracked pty agent session whose cwd contains `cwd`, if unique.
	 * A session known to run a different CLI than the one reporting is not a
	 * candidate: a Codex hook must not flip a Claude Code terminal's state.
	 */
	private matchByCwd(
		cwd: string,
		adapterId?: string,
	): Session | "ambiguous" | null {
		let best: Session | null = null;
		let bestLength = -1;
		let tie = false;
		for (const session of this.sessions.values()) {
			if (session.external || !session.meta.cwd) continue;
			if (
				adapterId &&
				session.adapter !== genericAdapter &&
				session.adapter.id !== adapterId
			) {
				continue;
			}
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
		if (session.unknownSince !== null) {
			const recheck = session.unknownSince + this.unknownWithdrawMs;
			due = due === null ? recheck : Math.min(due, recheck);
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
		const recheckDue =
			session.unknownSince !== null &&
			now - session.unknownSince >= this.unknownWithdrawMs;
		if (
			(session.sampleDueAt !== null && session.sampleDueAt <= now) ||
			recheckDue
		) {
			if (session.sampleDueAt !== null && session.sampleDueAt <= now) {
				session.sampleDueAt = null;
			}
			this.sample(session, now);
			this.trackUnknownRun(session, now);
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
		// No frame, no reading: a missing mirror is not "nothing recognized".
		session.lastReading = null;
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
			adapterId: session.adapter.id,
			provider: session.meta.provider,
			verdict,
			previousState,
			hadTurn: session.hadTurn,
		};
		for (const listener of [...this.listeners]) listener(change);
	}
}
