import type { ScreenReading, ScreenState, SettleTimes } from "../types.js";

export const UNRECOGNIZED_WITHDRAW_MS = 10_000;

type Settling = keyof SettleTimes;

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
	// Once the agent has left, a dialog is as likely one that a shell command
	// printed, so none counts until an agent is known to be there again. A
	// failure does not show one: Codex prints its config error and quits.
	private agentGone = false;

	constructor(private readonly settle: SettleTimes) {}

	/** An agent was started, so the next dialog can be its own. */
	noteLaunch(): void {
		this.agentGone = false;
	}

	/** `null` means no frame could be read. */
	observe(reading: ScreenReading | null, at: number): ScreenChange | null {
		if (reading === null) {
			// Nothing is known about the gap, so no run continues across it.
			this.pending = null;
			this.unrecognizedSince = null;
			return null;
		}
		const state = this.stateOf(reading);
		if (state === "unknown") return this.observeUnrecognized(reading.rule, at);

		this.unrecognizedSince = null;
		if (state === this.reported) {
			this.pending = null;
			return null;
		}
		if (state === "exited") return this.report(state, reading.rule, at, at);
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

	private stateOf({ state }: ScreenReading): Exclude<ScreenState, "menu"> {
		if (state !== "waiting" && state !== "menu") return state;
		if (this.agentGone) return "unknown";
		return state === "menu" && this.restedSinceWork ? "unknown" : "waiting";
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
		if (state === "exited") this.agentGone = true;
		if (state === "idle" || state === "working") this.agentGone = false;
		return { state, rule, since, at };
	}
}
