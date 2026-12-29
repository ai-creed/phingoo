import {
	type AttentionClock,
	CandidateTracker,
	type SampleInfo,
	type TurnWindow,
} from "../candidate-tracker.js";
import type { ConversationBindings } from "../conversation/bindings.js";
import { readTurnReply } from "../conversation/read-turn-reply.js";
import type { ConversationRef } from "../conversation/resume-form.js";
import { ExitLines } from "../screen/exit-lines.js";
import {
	frameFromMirror,
	linesOfMirror,
	type MarkedMirror,
	type MirrorView,
} from "../screen/frame.js";
import { readerFor } from "../screen/index.js";
import type { ReplyEvidence } from "../transcript/select-reply.js";
import type {
	AttentionProvider,
	AttentionVerdict,
	ScreenFrame,
} from "../types.js";
import { toLiveState } from "./candidate-mapping.js";
import type { CaptureRecord, ReportAttribution } from "./capture-store.js";
import { StatusCallLookups } from "./status-call-lookups.js";

const LATE_WAKE_MS = 1_000;
const RANDOM_MIN_MS = 5 * 60 * 1000;
const RANDOM_SPAN_MS = 10 * 60 * 1000;

export type ShadowMirror = MirrorView &
	MarkedMirror & { drained(): Promise<void> };

export type ShadowContext = {
	home: string;
	clock: AttentionClock;
	random: () => number;
	bindings: ConversationBindings;
	/** Status calls that have confirmed a report. */
	usedCalls: Set<string>;
	mirrorOf: (terminalSessionId: string) => ShadowMirror | undefined;
	append: (record: CaptureRecord) => void;
};

export type ShadowAgentIdentity = {
	workspaceId: string;
	worktreeId: string;
	terminalSessionId: string;
	provider: AttentionProvider;
	startedAt: number;
	generation: number;
	/** The agent was seen to leave. */
	onExit: () => void;
};

/** One terminal's candidate, and what is written down about it. */
export class ShadowAgent {
	/** The conversation claimed for the agent now in the terminal. */
	ref: ConversationRef | null = null;
	/** When the agent left, until it is seen again. A rebinding says neither. */
	leftAt: number | null = null;
	/**
	 * Whether the screen has shown an agent that is still there, even if it cannot
	 * be read just now. A terminal can be published as an agent's while it holds a
	 * bare shell.
	 */
	running = false;
	readonly provider: AttentionProvider;
	private readonly tracker: CandidateTracker;
	private readonly exits: ExitLines;
	private readonly lookups: StatusCallLookups;
	private disposed = false;
	private generation: number;
	private awaitingMirror = false;
	private moreOutput = false;
	private hasNewOutput = false;
	private frame: ScreenFrame | null = null;
	private frameMissing = false;
	private nextRandomAt: number;
	private confirmed: {
		generation: number;
		turn: number;
		state: string;
	} | null = null;
	private readonly disagreements = new Set<string>();

	constructor(
		private readonly context: ShadowContext,
		private readonly identity: ShadowAgentIdentity,
	) {
		this.provider = identity.provider;
		this.generation = identity.generation;
		this.lookups = new StatusCallLookups(
			context.home,
			context.clock,
			context.usedCalls,
		);
		this.nextRandomAt = context.clock.now() + this.randomInterval();
		const mirrorOf = () => context.mirrorOf(identity.terminalSessionId);
		this.exits = new ExitLines(linesOfMirror(mirrorOf));
		this.tracker = new CandidateTracker({
			reader: readerFor(identity.provider),
			readFrame: () => {
				const mirror = mirrorOf();
				return mirror ? frameFromMirror(mirror) : null;
			},
			exits: this.exits,
			clock: context.clock,
			startedAt: identity.startedAt,
			generation: identity.generation,
			readReply: (window, mayRead) => this.readReply(window, mayRead),
			onVerdict: (verdict) => this.onVerdict(verdict),
			onSample: (sample) => this.onSample(sample),
		});
	}

	noteOutput(): void {
		this.hasNewOutput = true;
		this.sampleWhenParsed();
	}

	/**
	 * The mirror parses asynchronously: a sample asked for now could be taken
	 * before the last chunk is on the screen, with none to follow.
	 */
	sampleWhenParsed(): void {
		if (this.awaitingMirror) {
			this.moreOutput = true;
			return;
		}
		this.awaitingMirror = true;
		this.moreOutput = false;
		const parsed = async () => {
			await this.context.mirrorOf(this.identity.terminalSessionId)?.drained();
		};
		const sample = () => {
			if (this.disposed) return;
			this.awaitingMirror = false;
			this.tracker.noteOutput();
			if (this.moreOutput) this.sampleWhenParsed();
		};
		void parsed().then(sample, sample);
	}

	get exited(): boolean {
		return this.leftAt !== null;
	}

	/** The terminal was told of an agent of this provider, by a line sent `lineAt`. */
	noteLaunch(lineAt?: number): void {
		this.tracker.noteLaunch(lineAt);
	}

	/** Claims `ref` for this agent; another one while it runs is a rebinding. */
	claim(ref: ConversationRef): boolean {
		if (this.ref?.conversationId === ref.conversationId) return false;
		if (this.ref && this.running) this.tracker.noteRebound();
		this.ref = ref;
		this.context.bindings.claim(this.instance(), ref);
		return true;
	}

	/** Leaves alone a claim that the terminal holds for its next agent. */
	unclaim(): void {
		if (!this.ref) return;
		this.ref = null;
		this.context.bindings.release(this.identity.terminalSessionId);
	}

	/**
	 * A verdict read from a transcript that two terminals claim cannot stand:
	 * rebinding withdraws it, and the next read finds the duplicate.
	 */
	withdrawTranscriptVerdict(): void {
		const { rule } = this.tracker.current();
		if (!this.ref || !/^(intent\.|reply\.api-error$)/.test(rule)) return;
		this.tracker.noteRebound();
		this.context.bindings.claim(this.instance(), this.ref);
	}

	/** Fixes the turn at once; the transcript may take a while to show the call. */
	async attribute(
		state: string,
		atMs: number,
		after: number | undefined,
	): Promise<ReportAttribution> {
		const { bindings } = this.context;
		const instance = this.instance();
		const bound = bindings.resolve(instance);
		if (!bound.ok) return { kind: "ambiguous", reason: "unbound" };
		const open = this.tracker.openTurn();
		if (!open) return { kind: "ambiguous", reason: "no-open-turn" };
		const { ref } = bound;
		const result = await this.lookups.find({
			ref,
			notBefore: this.ownFrom(ref, open.notBefore),
			state,
			atMs,
			after,
			stillBound: () => {
				if (this.disposed) return false;
				if (this.ownFrom(ref, open.startedAt) > open.startedAt) return false;
				if (this.tracker.current().generation !== open.generation) return false;
				const now = bindings.resolve(instance);
				return now.ok && now.ref.conversationId === ref.conversationId;
			},
		});
		if (result !== "found") {
			return {
				kind: "ambiguous",
				reason: result === "unbound" ? "unbound" : "not-in-transcript",
			};
		}
		this.confirmed = {
			generation: open.generation,
			turn: open.turn,
			state,
		};
		this.compare();
		return {
			kind: "confirmed",
			terminalSessionId: this.identity.terminalSessionId,
			provider: this.provider,
			conversationId: ref.conversationId,
			generation: open.generation,
			turn: open.turn,
			turnStartedAt: open.startedAt,
		};
	}

	/** Stops watching a terminal that lives on; returns the last generation. */
	close(): number {
		const { generation, turn } = this.tracker.current();
		const now = this.context.clock.now();
		this.record({
			state: "unknown",
			rule: "tracking.ended",
			since: now,
			emittedAt: now,
			generation,
			turn,
		});
		this.dispose();
		return generation;
	}

	/** The PTY is gone. */
	end(): void {
		this.tracker.noteExit();
		this.dispose();
	}

	dispose(): void {
		this.disposed = true;
		this.tracker.dispose();
		this.exits.drop();
		this.unclaim();
		this.lookups.cancel();
	}

	private instance(generation = this.tracker.current().generation) {
		const { workspaceId, worktreeId, terminalSessionId, provider } =
			this.identity;
		return {
			workspaceId,
			worktreeId,
			terminalSessionId,
			provider,
			generation,
		};
	}

	private ownFrom(ref: ConversationRef, from: number): number {
		const { terminalSessionId } = this.identity;
		return this.context.bindings.ownFrom(ref, terminalSessionId, from);
	}

	private async readReply(
		window: TurnWindow,
		mayRead: () => boolean,
	): Promise<ReplyEvidence> {
		const { bindings } = this.context;
		const instance = this.instance(window.generation);
		const unusable = (reason: "none" | "duplicate-claim"): ReplyEvidence => ({
			kind: "unusable",
			reason: reason === "none" ? "unbound" : reason,
		});
		const before = bindings.resolve(instance);
		if (!before.ok) return unusable(before.reason);
		const read = (notBefore: number) =>
			readTurnReply({
				home: this.context.home,
				ref: before.ref,
				window: { ...window, notBefore },
				mayRead,
			});
		const finished = (r: ReplyEvidence) =>
			r.kind === "completed" || r.kind === "failed";
		const ownFrom = () => this.ownFrom(before.ref, window.notBefore);
		let reply = await read(window.notBefore);
		const from = ownFrom();
		if (from > window.notBefore && finished(reply)) {
			reply = await read(from);
			// Neither says anything yet about whose turn it is.
			const open =
				reply.kind === "pending" &&
				["writing", "read-timeout"].includes(reply.reason);
			if (!finished(reply) && !open) return unusable("duplicate-claim");
		}
		const after = bindings.resolve(instance);
		if (!after.ok) return unusable(after.reason);
		if (after.ref.conversationId !== before.ref.conversationId) {
			return unusable("none");
		}
		// Another terminal can have come and gone while the file was read.
		return "startedAt" in reply && reply.startedAt < ownFrom()
			? unusable("duplicate-claim")
			: reply;
	}

	private record(verdict: AttentionVerdict): void {
		const { terminalSessionId, worktreeId, provider } = this.identity;
		this.context.append({
			type: "candidate",
			ts: verdict.emittedAt,
			terminalSessionId,
			worktreeId,
			provider,
			...verdict,
		});
	}

	private onVerdict(verdict: AttentionVerdict): void {
		this.record(verdict);
		const rebound = verdict.rule === "conversation.rebound";
		const left = !rebound && verdict.generation > this.generation;
		this.generation = verdict.generation;
		if (left) {
			this.leftAt = verdict.since;
			this.running = false;
			this.unclaim();
			this.identity.onExit();
		} else if (!rebound) {
			this.leftAt = null;
			this.running = true;
		}
		this.snapshot("transition");
		this.compare();
	}

	private onSample({ dueAt, at, frame }: SampleInfo): void {
		this.frame = frame;
		const lateMs = at - dueAt;
		if (!frame && !this.frameMissing) this.gap("missing-frame", at, lateMs);
		this.frameMissing = !frame;
		if (lateMs > LATE_WAKE_MS) this.gap("late-wake", at, lateMs);
		// Without an agent it would be a shell's screen, which nobody evaluates.
		if (frame && this.running && this.hasNewOutput && at >= this.nextRandomAt) {
			this.hasNewOutput = false;
			this.nextRandomAt = at + this.randomInterval();
			this.snapshot("random");
		}
	}

	private randomInterval(): number {
		return RANDOM_MIN_MS + this.context.random() * RANDOM_SPAN_MS;
	}

	private gap(
		kind: "missing-frame" | "late-wake",
		ts: number,
		lateMs: number,
	): void {
		const { terminalSessionId } = this.identity;
		this.context.append({
			type: "gap",
			ts,
			terminalSessionId,
			kind,
			lateMs,
		});
	}

	private snapshot(reason: "transition" | "disagreement" | "random"): void {
		if (!this.frame) return;
		this.context.append({
			type: "snapshot",
			ts: this.context.clock.now(),
			terminalSessionId: this.identity.terminalSessionId,
			reason,
			frame: this.frame,
		});
	}

	/** Against the latest confirmed report of the verdict's own turn. */
	private compare(): void {
		const { state, generation, turn } = this.tracker.current();
		const shown = toLiveState(state);
		const report = this.confirmed;
		if (
			!shown ||
			report?.generation !== generation ||
			report.turn !== turn ||
			report.state === shown
		) {
			return;
		}
		const pair = `${generation}:${turn}:${shown}:${report.state}`;
		if (this.disagreements.has(pair)) return;
		this.disagreements.add(pair);
		this.snapshot("disagreement");
	}
}
