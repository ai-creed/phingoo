import { classifyReply } from "./intent/classify-reply.js";
import { type ScreenChange, ScreenStabilizer } from "./screen/stabilizer.js";
import type { ReplyEvidence } from "./transcript/select-reply.js";
import type {
	AttentionVerdict,
	CandidateState,
	ScreenFrame,
	ScreenReader,
	ScreenReading,
} from "./types.js";

export const SAMPLE_INTERVAL_MS = 100;
const UNREADABLE_RETRY_MS = 1_000;
/** A transcript can be written after the screen already shows the turn's end. */
export const REPLY_RETRY_MS = 250;
export const REPLY_RETRY_LIMIT_MS = 2_000;
/**
 * From here on no read starts and no answer counts. Timers never fire on time,
 * so an end at the limit itself would lose the read that is due there.
 */
const REPLY_READ_END_MS = REPLY_RETRY_LIMIT_MS + REPLY_RETRY_MS;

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

/** The turn now in progress and the lower end of its reply window. */
export type OpenTurn = {
	generation: number;
	turn: number;
	/** `since` of the turn's first settled state. */
	startedAt: number;
	notBefore: number;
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
	/** Where the count starts, for a tracker that replaces another. */
	generation?: number;
	readReply: (window: TurnWindow) => Promise<ReplyEvidence>;
	onVerdict: (v: AttentionVerdict) => void;
	onSample?: (s: SampleInfo) => void;
};

/** The finished turn on screen, and how far the reading of its reply has got. */
type TurnEnd = {
	since: number;
	/** The upper end of the reply window. */
	endedAt: number;
	/** `dropped`: the screen stopped showing the end before a reply was applied. */
	status: "reading" | "dropped" | "decided";
	openedAt: number;
	/** Which multiple of the retry interval the last read started in. */
	slot: number;
	/** The wait for the next read, or the limit on the read in flight. */
	timer: { handle: unknown } | null;
};

/** What the tracker was like when a read started. */
type ReadToken = {
	generation: number;
	turn: number;
	binding: number;
	read: number;
};

/**
 * The candidate state of one live terminal: samples its screen, follows turns
 * and reports each change of verdict.
 */
export class CandidateTracker {
	private stabilizer: ScreenStabilizer;
	private verdict: AttentionVerdict;
	private generation: number;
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
	private turnEnd: TurnEnd | null = null;
	private binding = 0;
	private reads = 0;
	/** No reply to a turn that opens from now on can have started before this. */
	private replyFloor: number;
	private turnNotBefore: number;
	private turnStartedAt: number;
	/** `since` of the screen's last completion. */
	private endedAt = 0;
	// Kept over a rebinding, so a turn that had ended is not given a later end.
	private carriedEnd: number | null = null;
	// The terminal was rebound during or just after a turn, so the next idle
	// ends that turn for the new conversation.
	private carriedTurn = false;

	constructor(private readonly deps: TrackerDeps) {
		this.generation = deps.generation ?? 1;
		this.replyFloor = deps.startedAt;
		this.turnNotBefore = deps.startedAt;
		this.turnStartedAt = deps.startedAt;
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
		this.forgetTurnEnd();
		this.schedule();
		if (this.exitCounted) return;
		this.startGeneration();
		this.publish("unknown", "terminal.exit", this.deps.clock.now());
	}

	/** The terminal now holds another conversation. */
	noteRebound(): void {
		if (this.stopped()) return;
		const carried = this.carriedTurn || this.turnOpen || this.endedByIdle;
		const carriedEnd = this.carriedTurn
			? this.carriedEnd
			: this.endedByIdle
				? this.endedAt
				: null;
		this.binding++;
		this.startGeneration();
		this.carriedTurn = carried;
		this.carriedEnd = carriedEnd;
		// A PTY exit from here on ends the new conversation.
		this.exitCounted = false;
		// The old exit hint stays up until the next agent draws over it, and a
		// new stabilizer would report it as another exit.
		if (this.exitOnScreen) {
			this.stabilizer.observe(null, this.deps.clock.now());
			this.stabilizer.noteLaunch();
		} else {
			this.stabilizer = new ScreenStabilizer(this.deps.reader.settle);
		}
		this.requestSample(SAMPLE_INTERVAL_MS);
		this.schedule();
		this.publish("unknown", "conversation.rebound", this.deps.clock.now());
	}

	/**
	 * An agent was started. Turns from before the line that started it are not its
	 * own; without a line it may have been at work for a while.
	 */
	noteLaunch(lineAt?: number): void {
		this.stabilizer.noteLaunch();
		if (lineAt !== undefined) this.raiseReplyFloor(lineAt);
	}

	current(): AttentionVerdict {
		return this.verdict;
	}

	/** Null between turns, from the moment one ends. */
	openTurn(): OpenTurn | null {
		if (!this.turnOpen) return null;
		return {
			generation: this.generation,
			turn: this.turn,
			startedAt: this.turnStartedAt,
			notBefore: this.turnNotBefore,
		};
	}

	dispose(): void {
		this.disposed = true;
		this.forgetTurnEnd();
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
		const frame = this.readFrame();
		if (!frame) this.requestSample(UNREADABLE_RETRY_MS);
		const generation = this.generation;
		try {
			this.deps.onSample?.({ dueAt, at, frame });
		} catch {
			// A listener's failure must not cost the sample.
		}
		if (this.stopped()) return;
		// onSample may have rebound the terminal: the frame is then stale.
		if (generation === this.generation) {
			const reading = this.judge(frame);
			if (frame && !reading) this.requestSample(UNREADABLE_RETRY_MS);
			// Before anything settles: a late reply must not speak for this screen.
			if (reading?.state !== "idle") this.dropReply();
			const change = this.stabilizer.observe(reading, at);
			if (change) this.apply(change);
			else if (reading?.state === "idle") this.resumeReply();
		}
		this.schedule();
	}

	// What these two throw from a timer or a promise would be unhandled.
	private readFrame(): ScreenFrame | null {
		try {
			return this.deps.readFrame();
		} catch {
			return null;
		}
	}

	private judge(frame: ScreenFrame | null): ScreenReading | null {
		if (!frame) return null;
		try {
			return this.deps.reader.read(frame);
		} catch {
			return null;
		}
	}

	private apply({ state, rule, since }: ScreenChange): void {
		this.exitOnScreen = state === "exited";
		this.exitCounted = this.exitOnScreen;
		// Every change means the screen moved on from the end it was showing.
		this.forgetTurnEnd();
		switch (state) {
			case "working":
				this.beginTurn(since);
				this.publish("working", rule, since);
				break;
			case "waiting":
				if (this.rested) this.beginTurn(since);
				this.publish("explicit-waiting", rule, since);
				break;
			case "idle": {
				let endedAt = since;
				if (this.carriedTurn) {
					// Not `beginTurn`: the turn keeps the window it started with.
					this.carriedTurn = false;
					this.turn++;
					this.turnOpen = true;
					endedAt = this.carriedEnd ?? since;
				}
				this.endedByIdle ||= this.turnOpen;
				this.turnOpen = false;
				this.rested = true;
				// At start-up too: a turn seen later cannot be one that was over.
				this.raiseReplyFloor(since);
				if (this.endedByIdle) {
					this.endedAt = endedAt;
					this.awaitReply(since, endedAt);
				} else {
					this.publish("idle", rule, since);
				}
				break;
			}
			case "failed":
				if (this.turnOpen || this.endedByIdle || this.carriedTurn) {
					this.raiseReplyFloor(since);
				}
				this.carriedTurn = false;
				this.turnOpen = false;
				this.endedByIdle = false;
				this.rested = true;
				this.publish("failed", rule, since);
				break;
			case "exited":
				this.raiseReplyFloor(since);
				this.startGeneration();
				this.publish("unknown", rule, since);
				break;
			case "withdrawn":
				this.publish("unknown", rule, since);
				break;
		}
	}

	private beginTurn(since: number): void {
		if (this.turnOpen) return;
		this.turnStartedAt = since;
		this.turn++;
		this.turnOpen = true;
		this.endedByIdle = false;
		this.carriedTurn = false;
		this.turnNotBefore = this.replyFloor;
	}

	private raiseReplyFloor(at: number): void {
		this.replyFloor = Math.max(this.replyFloor, at);
	}

	private awaitReply(since: number, endedAt: number): void {
		const end: TurnEnd = {
			since,
			endedAt,
			status: "reading",
			openedAt: this.deps.clock.now(),
			slot: 0,
			timer: null,
		};
		this.turnEnd = end;
		this.publish("unknown", "turn-end.unverified", since);
		// `onVerdict` may have disposed or rebound the tracker.
		if (this.turnEnd === end) this.startRead(end);
	}

	/** Starts a new window for an end whose reads the screen interrupted. */
	private resumeReply(): void {
		const end = this.turnEnd;
		if (end?.status !== "dropped") return;
		end.status = "reading";
		end.openedAt = this.deps.clock.now();
		end.slot = 0;
		this.startRead(end);
	}

	private dropReply(): void {
		const end = this.turnEnd;
		if (end?.status !== "reading") return;
		end.status = "dropped";
		this.clearReadTimer(end);
	}

	private forgetTurnEnd(): void {
		if (this.turnEnd) this.clearReadTimer(this.turnEnd);
		this.turnEnd = null;
	}

	private clearReadTimer(end: TurnEnd): void {
		if (end.timer) this.deps.clock.clearTimer(end.timer.handle);
		end.timer = null;
	}

	private startRead(end: TurnEnd): void {
		const now = this.deps.clock.now();
		const elapsed = now - end.openedAt;
		// A read that never answers would leave the end unverified for good.
		const handle = this.deps.clock.setTimer(
			() => this.giveUp(end, "read-timeout"),
			REPLY_READ_END_MS - elapsed,
		);
		end.timer = { handle };
		end.slot = Math.floor(elapsed / REPLY_RETRY_MS);
		const token: ReadToken = {
			generation: this.generation,
			turn: this.turn,
			binding: this.binding,
			read: ++this.reads,
		};
		const window: TurnWindow = {
			generation: this.generation,
			turn: this.turn,
			notBefore: this.turnNotBefore,
			endedAt: end.endedAt,
		};
		// Async, so that a synchronous throw is a rejection too.
		void (async () => this.deps.readReply(window))().then(
			(reply) => this.onReply(token, reply),
			() => this.onReply(token, { kind: "pending", reason: "read-failed" }),
		);
	}

	private onReply(token: ReadToken, reply: ReplyEvidence): void {
		const end = this.turnEnd;
		if (
			end?.status !== "reading" ||
			token.generation !== this.generation ||
			token.turn !== this.turn ||
			token.binding !== this.binding ||
			token.read !== this.reads
		) {
			return;
		}
		this.clearReadTimer(end);
		if (this.readsAreOver(end)) {
			this.giveUp(end, "read-timeout");
			return;
		}
		// The screen may have changed since it was last sampled. This look is not
		// a sample: it feeds neither the stabilizer nor `onSample`.
		if (this.judge(this.readFrame())?.state !== "idle") {
			this.dropReply();
			this.requestSample(0);
			this.schedule();
			return;
		}
		switch (reply.kind) {
			case "completed": {
				const { intent, rule } = classifyReply(reply.text);
				this.decide(
					end,
					intent === "waiting" ? "conversational-waiting" : intent,
					rule,
				);
				break;
			}
			case "failed":
				this.decide(end, "failed", "reply.api-error");
				break;
			case "unusable":
				this.giveUp(end, reply.reason);
				break;
			case "pending":
				this.retry(end, reply.reason);
				break;
		}
	}

	private retry(end: TurnEnd, reason: string): void {
		const elapsed = this.deps.clock.now() - end.openedAt;
		const slot = Math.max(end.slot + 1, Math.ceil(elapsed / REPLY_RETRY_MS));
		const offset = slot * REPLY_RETRY_MS;
		if (offset > REPLY_RETRY_LIMIT_MS) {
			this.giveUp(end, reason);
			return;
		}
		const handle = this.deps.clock.setTimer(
			() => {
				if (this.readsAreOver(end)) this.giveUp(end, reason);
				else this.startRead(end);
			},
			Math.max(0, offset - elapsed),
		);
		end.timer = { handle };
	}

	private readsAreOver(end: TurnEnd): boolean {
		return this.deps.clock.now() - end.openedAt >= REPLY_READ_END_MS;
	}

	private giveUp(end: TurnEnd, reason: string): void {
		this.decide(end, "unknown", `reply.${reason}`);
	}

	private decide(end: TurnEnd, state: CandidateState, rule: string): void {
		end.status = "decided";
		this.publish(state, rule, end.since);
	}

	private startGeneration(): void {
		this.forgetTurnEnd();
		this.carriedTurn = false;
		this.generation++;
		this.turn = 0;
		this.turnOpen = false;
		this.rested = false;
		this.endedByIdle = false;
		this.carriedEnd = null;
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
		try {
			this.deps.onVerdict(this.verdict);
		} catch {
			// A listener's failure must not cost the timer set after this.
		}
	}
}
