import { type ScreenChange, ScreenStabilizer } from "./screen/stabilizer.js";
import type {
	AttentionVerdict,
	CandidateState,
	ScreenFrame,
	ScreenReader,
} from "./types.js";

export const SAMPLE_INTERVAL_MS = 100;
const UNREADABLE_RETRY_MS = 1_000;

export type AttentionClock = {
	now(): number;
	setTimer(fn: () => void, delayMs: number): unknown;
	clearTimer(handle: unknown): void;
};

/** Where the reply that ended a turn has to lie in time. */
export type TurnWindow = {
	generation: number;
	turn: number;
	notBefore: number;
	endedAt: number;
};

export type SampleInfo = {
	dueAt: number;
	at: number;
	frame: ScreenFrame | null;
};

export type TrackerDeps = {
	reader: ScreenReader;
	readFrame: () => ScreenFrame | null;
	clock: AttentionClock;
	startedAt: number;
	onVerdict: (v: AttentionVerdict) => void;
	onSample?: (s: SampleInfo) => void;
};

/**
 * The candidate state of one live terminal: samples its screen, follows turns
 * and reports each change of verdict.
 */
export class CandidateTracker {
	private stabilizer: ScreenStabilizer;
	private verdict: AttentionVerdict;
	private generation = 1;
	private turn = 0;
	private turnOpen = false;
	// The agent has been at rest (idle, at start-up too, or failed), so a later
	// request is a turn's, even if its work was too short to be sampled.
	private rested = false;
	private endedByIdle = false;
	// The last thing the screen showed for certain was an agent leaving.
	private exitOnScreen = false;
	// One exit reaches us twice, from the screen and from the PTY.
	private exitCounted = false;
	private terminalGone = false;
	private disposed = false;
	private sampleAt: number | null = null;
	private timer: { handle: unknown; dueAt: number } | null = null;

	constructor(private readonly deps: TrackerDeps) {
		this.stabilizer = new ScreenStabilizer(deps.reader.settle);
		this.verdict = {
			state: "unknown",
			rule: "none",
			since: deps.startedAt,
			emittedAt: deps.startedAt,
			generation: this.generation,
			turn: this.turn,
		};
	}

	noteOutput(): void {
		if (this.stopped()) return;
		this.requestSample(SAMPLE_INTERVAL_MS);
		this.schedule();
	}

	noteResize(): void {
		this.noteOutput();
	}

	/** The PTY is gone: nothing can appear in this terminal any more. */
	noteExit(): void {
		if (this.stopped()) return;
		this.terminalGone = true;
		this.schedule();
		if (this.exitCounted) return;
		this.startGeneration();
		this.publish("unknown", "terminal.exit", this.deps.clock.now());
	}

	/** The terminal now holds another conversation. */
	noteRebound(): void {
		if (this.stopped()) return;
		this.startGeneration();
		// A PTY exit from here on ends the new conversation.
		this.exitCounted = false;
		// The old exit hint stays up until the next agent draws over it, and a
		// new stabilizer would report it as another exit.
		if (this.exitOnScreen) {
			this.stabilizer.observe(null, this.deps.clock.now());
		} else {
			this.stabilizer = new ScreenStabilizer(this.deps.reader.settle);
		}
		this.requestSample(SAMPLE_INTERVAL_MS);
		this.schedule();
		this.publish("unknown", "conversation.rebound", this.deps.clock.now());
	}

	current(): AttentionVerdict {
		return this.verdict;
	}

	dispose(): void {
		this.disposed = true;
		this.schedule();
	}

	private stopped(): boolean {
		return this.disposed || this.terminalGone;
	}

	/** An earlier pending sample stands, so steady output cannot postpone it. */
	private requestSample(delayMs: number): void {
		const at = this.deps.clock.now() + delayMs;
		this.sampleAt = Math.min(this.sampleAt ?? at, at);
	}

	private schedule(): void {
		const deadlines = [this.sampleAt, this.stabilizer.nextDeadline()].filter(
			(at) => at !== null,
		);
		const dueAt =
			this.stopped() || deadlines.length === 0 ? null : Math.min(...deadlines);
		if (this.timer?.dueAt === dueAt) return;
		const { clock } = this.deps;
		if (this.timer) clock.clearTimer(this.timer.handle);
		this.timer = null;
		if (dueAt === null) return;
		const handle = clock.setTimer(
			() => this.wake(dueAt),
			Math.max(0, dueAt - clock.now()),
		);
		this.timer = { handle, dueAt };
	}

	private wake(dueAt: number): void {
		this.timer = null;
		if (this.stopped()) return;
		this.sampleAt = null;
		const at = this.deps.clock.now();
		const frame = this.deps.readFrame();
		if (!frame) this.requestSample(UNREADABLE_RETRY_MS);
		const generation = this.generation;
		this.deps.onSample?.({ dueAt, at, frame });
		if (this.stopped()) return;
		// onSample may have rebound the terminal: the frame is then stale.
		if (generation === this.generation) {
			const change = this.stabilizer.observe(
				frame ? this.deps.reader.read(frame) : null,
				at,
			);
			if (change) this.apply(change);
		}
		this.schedule();
	}

	private apply({ state, rule, since }: ScreenChange): void {
		this.exitOnScreen = state === "exited";
		this.exitCounted = this.exitOnScreen;
		switch (state) {
			case "working":
				this.openTurn();
				this.publish("working", rule, since);
				break;
			case "waiting":
				if (this.rested) this.openTurn();
				this.publish("explicit-waiting", rule, since);
				break;
			case "idle":
				this.endedByIdle ||= this.turnOpen;
				this.turnOpen = false;
				this.rested = true;
				if (this.endedByIdle) {
					this.publish("unknown", "turn-end.unverified", since);
				} else {
					this.publish("idle", rule, since);
				}
				break;
			case "failed":
				this.turnOpen = false;
				this.endedByIdle = false;
				this.rested = true;
				this.publish("failed", rule, since);
				break;
			case "exited":
				this.startGeneration();
				this.publish("unknown", rule, since);
				break;
			case "withdrawn":
				this.publish("unknown", rule, since);
				break;
		}
	}

	private openTurn(): void {
		if (this.turnOpen) return;
		this.turn++;
		this.turnOpen = true;
		this.endedByIdle = false;
	}

	private startGeneration(): void {
		this.generation++;
		this.turn = 0;
		this.turnOpen = false;
		this.rested = false;
		this.endedByIdle = false;
	}

	private publish(state: CandidateState, rule: string, since: number): void {
		const last = this.verdict;
		if (
			state === last.state &&
			this.generation === last.generation &&
			(state !== "unknown" || rule === last.rule)
		) {
			return;
		}
		this.verdict = {
			state,
			rule,
			since,
			emittedAt: this.deps.clock.now(),
			generation: this.generation,
			turn: this.turn,
		};
		this.deps.onVerdict(this.verdict);
	}
}
