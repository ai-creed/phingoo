import type { ScreenReading, ScreenState, SettleTimes } from "../types.js";
import type { ExitLines } from "./exit-lines.js";
import { isAgents, UNKNOWN } from "./lines.js";

export const UNRECOGNIZED_WITHDRAW_MS = 10_000;

type Settling = keyof SettleTimes;
type Exit = NonNullable<ScreenReading["exit"]>;

export type ScreenChange = {
	state: Settling | "exited" | "withdrawn";
	rule: string;
	since: number;
	at: number;
};

/**
 * Turns one terminal's screen readings into the changes worth believing: a
 * state has to hold for its settle time, and a settled state outlives screens
 * that cannot be read for only so long.
 */
export class ScreenStabilizer {
	private reported: ScreenChange["state"] | null = null;
	private pending: { state: Settling; since: number } | null = null;
	private unrecognizedSince: number | null = null;
	// Once a turn has finished or failed, a dialog that names no request is more
	// likely one the user opened (to log in again, say) than the agent asking.
	private restedSinceWork = false;
	// Once the agent has left, a dialog or an error is as likely one that a shell
	// command printed, so none counts until an agent is known to be there again.
	private agentGone = false;
	// Work or an idle screen was believed since the start or the last exit. A
	// launch does not count: a program that fails to start leaves the shell.
	private agentSeen = false;

	constructor(
		private readonly settle: SettleTimes,
		private readonly exits: ExitLines,
	) {}

	/**
	 * What the screen says of the agent last seen on it. An exit line that was not
	 * there with it is its own, however much stands below; an older one says
	 * nothing. The reading has to be of the screen as it is now.
	 */
	resolve(reading: ScreenReading): ScreenReading {
		const { exit } = reading;
		this.exits.look(exit?.rows ?? []);
		if (!exit || !this.exits.vouched) return reading;
		const { rule, otherwise } = exit;
		if (this.isOwn(exit)) return { state: "exited", rule, exit };
		return this.isInDoubt(exit) ? { ...UNKNOWN, exit } : { ...otherwise, exit };
	}

	/** Whether the agent last seen printed the last exit line; null if nobody can know. */
	private isOwn({ rows }: Exit): boolean | null {
		if (this.reported === "exited") return false;
		const isOld = this.exits.isOld(rows[rows.length - 1]);
		return isOld === null ? null : !isOld;
	}

	private isInDoubt(exit: Exit): boolean {
		return this.isOwn(exit) === null && !isAgents(exit.otherwise);
	}

	/** An agent was started, so the next dialog or error can be its own. */
	noteLaunch(): void {
		this.agentGone = false;
	}

	/** Another conversation: what the screen shows is to be reported afresh. */
	noteRebound(): void {
		this.noteLaunch();
		this.pending = null;
		this.unrecognizedSince = null;
		this.restedSinceWork = false;
		// An old exit hint stays up until the next agent draws over it.
		if (this.reported !== "exited") this.reported = null;
	}

	/** `null` means no frame could be read. */
	observe(found: ScreenReading | null, at: number): ScreenChange | null {
		if (found === null) {
			// Nothing is known about the gap, so no run continues across it.
			this.pending = null;
			this.unrecognizedSince = null;
			return null;
		}
		const reading = this.resolve(found);
		const below = reading.exit?.otherwise ?? reading;
		if (reading.exit && this.exits.vouched && this.isInDoubt(reading.exit)) {
			this.agentGone = true;
			this.agentSeen = false;
		}
		if (isAgents(below) || reading.state === "exited") this.exits.vouch();
		const state = this.stateOf(reading);
		if (state === "unknown") return this.observeUnrecognized(reading.rule, at);

		this.unrecognizedSince = null;
		if (state === this.reported) {
			this.pending = null;
			return null;
		}
		if (state === "exited") {
			const change = this.report(state, reading.rule, at, at);
			const next = this.stateOf(below);
			// Another agent was started before this one was seen to have left.
			if (next !== "unknown" && next !== "exited") {
				this.pending = { state: next, since: at };
			}
			return change;
		}
		if (this.pending?.state !== state) this.pending = { state, since: at };
		const { since } = this.pending;
		if (at - since < this.settle[state]) return null;
		return this.report(state, reading.rule, since, at);
	}

	/** When a fresh reading could next change something, or null. */
	nextDeadline(): number | null {
		if (this.pending) {
			return this.pending.since + this.settle[this.pending.state];
		}
		if (this.unrecognizedSince === null || !this.canWithdraw()) return null;
		return this.unrecognizedSince + UNRECOGNIZED_WITHDRAW_MS;
	}

	private stateOf({
		state,
		shellLike,
	}: ScreenReading): Exclude<ScreenState, "menu"> {
		// An agent's own screen may be half redrawn before it has settled.
		const goesOn = this.agentSeen || this.pending?.state === state;
		if (shellLike && !goesOn) return "unknown";
		if (state !== "waiting" && state !== "menu" && state !== "failed") {
			return state;
		}
		if (this.agentGone) return "unknown";
		if (state !== "menu") return state;
		return this.restedSinceWork ? "unknown" : "waiting";
	}

	private observeUnrecognized(rule: string, at: number): ScreenChange | null {
		this.pending = null;
		const since = (this.unrecognizedSince ??= at);
		if (!this.canWithdraw() || at - since < UNRECOGNIZED_WITHDRAW_MS) {
			return null;
		}
		return this.report("withdrawn", rule, since, at);
	}

	private canWithdraw(): boolean {
		return (
			this.reported !== null &&
			this.reported !== "withdrawn" &&
			this.reported !== "exited"
		);
	}

	private report(
		state: ScreenChange["state"],
		rule: string,
		since: number,
		at: number,
	): ScreenChange {
		this.pending = null;
		this.reported = state;
		if (state === "idle" || state === "failed") this.restedSinceWork = true;
		if (state === "working" || state === "exited") this.restedSinceWork = false;
		if (state === "exited") {
			this.agentGone = true;
			this.agentSeen = false;
		}
		if (state === "idle" || state === "working") {
			this.agentGone = false;
			this.agentSeen = true;
		}
		return { state, rule, since, at };
	}
}
