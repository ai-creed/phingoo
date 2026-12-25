import { TERMINAL_STATE_HOLD_MS } from "./terminal-state.js";
import type {
	AgentAdapter,
	AgentRunState,
	AgentRunVerdict,
	AgentSignal,
	ScreenFrame,
	ScreenReading,
} from "./types.js";

const SIGNAL_STATE: Record<AgentSignal["kind"], AgentRunState | null> = {
	"session-start": null,
	"turn-start": "working",
	"tool-start": "working",
	"tool-end": "working",
	"needs-input": "waiting",
	"turn-end": "done",
	error: "failed",
	"session-end": null,
};

function holdMs(state: AgentRunState): number {
	return state === "unknown" ? 0 : TERMINAL_STATE_HOLD_MS[state];
}

type Evidence = {
	state: AgentRunState;
	/** When this evidence's state last CHANGED (not when it was last seen). */
	at: number;
	source: AgentRunVerdict["source"];
	rule: string;
	detail: string | null;
};

/**
 * Fuses the three zero-token evidence streams of one agent session into a
 * single run state.
 *
 * Rule of fusion: the evidence whose state changed most recently wins. A hook
 * that says "needs input" is overridden the moment the screen changes to the
 * spinner (the user answered); a screen that has shown the idle prompt for a
 * minute does not override a newer transcript event. Screen readings must
 * additionally hold for the adapter's settle time, so a half-painted frame
 * or the gap between two tool calls never flips the state. The agent's own
 * terminal state reports (OSC 7501, source "terminal") are signals that must
 * likewise hold for `TERMINAL_STATE_HOLD_MS`: the CLIs report `done` for an
 * instant before a tool call and `working` for an instant at start-up.
 */
export class AgentStateDetector {
	private screenCandidate: (ScreenReading & { firstSeenAt: number }) | null =
		null;
	private screen: Evidence | null = null;
	private signal: Evidence | null = null;
	/** A terminal state report still inside its hold time. */
	private heldSignal: Evidence | null = null;
	private lifecycle: Evidence | null = null;
	private verdict: AgentRunVerdict;

	constructor(
		readonly adapter: AgentAdapter,
		startedAt = 0,
	) {
		this.verdict = {
			state: "unknown",
			since: startedAt,
			source: "none",
			rule: "none",
			detail: null,
		};
	}

	pushFrame(frame: ScreenFrame, at: number): AgentRunVerdict {
		const reading = this.adapter.readScreen(frame);
		const c = this.screenCandidate;
		if (!c || c.state !== reading.state) {
			this.screenCandidate = { ...reading, firstSeenAt: at };
		} else {
			// Same state: keep the start time, refresh rule/detail.
			this.screenCandidate = { ...reading, firstSeenAt: c.firstSeenAt };
		}
		return this.poll(at);
	}

	pushSignal(signal: AgentSignal): AgentRunVerdict {
		const state = SIGNAL_STATE[signal.kind];
		if (signal.tentative && this.verdict.state !== "unknown") {
			return this.poll(signal.at);
		}
		if (signal.source === "terminal" && state !== null) {
			if (state === this.signal?.state) {
				// Back to what is already believed: the report in between
				// was a transient and is dropped.
				this.heldSignal = null;
			} else if (holdMs(state) > 0) {
				if (this.heldSignal?.state !== state) {
					this.heldSignal = {
						state,
						at: signal.at,
						source: signal.source,
						rule: `${signal.source}.${signal.kind}`,
						detail: signal.detail,
					};
				}
				return this.poll(signal.at);
			} else {
				this.heldSignal = null;
			}
		}
		if (state !== null) {
			// A repeat of the same state keeps its original start time, so a
			// stream of tool events does not keep out-dating the screen.
			if (!this.signal || this.signal.state !== state) {
				this.signal = {
					state,
					at: signal.at,
					source: signal.source,
					rule: `${signal.source}.${signal.kind}`,
					detail: signal.detail,
				};
			} else if (signal.detail) {
				this.signal = { ...this.signal, detail: signal.detail };
			}
		}
		return this.poll(signal.at);
	}

	pushExit(exitCode: number | null, at: number): AgentRunVerdict {
		this.lifecycle = {
			state: exitCode === null || exitCode === 0 ? "done" : "failed",
			at,
			source: "lifecycle",
			rule: exitCode ? "lifecycle.exit-nonzero" : "lifecycle.exit",
			detail: exitCode ? `exited with code ${exitCode}` : null,
		};
		return this.poll(at);
	}

	/** Advance time (settle timers) and return the current verdict. */
	poll(at: number): AgentRunVerdict {
		const held = this.heldSignal;
		if (held && at - held.at >= holdMs(held.state)) {
			// Believed from the moment it was reported, like a settled screen.
			if (this.signal?.state !== held.state) this.signal = held;
			this.heldSignal = null;
		}
		const c = this.screenCandidate;
		if (c && c.state !== "unknown" && c.state !== this.screen?.state) {
			const userMenu =
				c.state === "waiting" &&
				this.adapter.waitingOnlyAfterWork === true &&
				this.screen?.state === "done";
			if (!userMenu && at - c.firstSeenAt >= this.adapter.settle[c.state]) {
				this.screen = {
					state: c.state,
					at: c.firstSeenAt,
					source: "screen",
					rule: c.rule,
					detail: c.detail,
				};
			}
		} else if (c && this.screen && c.state === this.screen.state) {
			this.screen = { ...this.screen, rule: c.rule, detail: c.detail };
		}

		let best: Evidence | null = this.lifecycle;
		if (!best) {
			for (const e of [this.signal, this.screen]) {
				if (e && (!best || e.at > best.at)) best = e;
			}
		}
		if (best && best.state !== this.verdict.state) {
			this.verdict = {
				state: best.state,
				since: best.at,
				source: best.source,
				rule: best.rule,
				detail: best.detail,
			};
		} else if (best) {
			this.verdict = {
				...this.verdict,
				source: best.source,
				rule: best.rule,
				detail: best.detail ?? this.verdict.detail,
			};
		}
		return this.verdict;
	}

	current(): AgentRunVerdict {
		return this.verdict;
	}

	/**
	 * Earliest future time at which `poll` could change the verdict with no
	 * new input (a screen reading finishing its settle time, a terminal state
	 * report finishing its hold time), or null.
	 */
	nextDeadline(): number | null {
		const held = this.heldSignal;
		const heldAt = held ? held.at + holdMs(held.state) : null;
		const screenAt = this.screenDeadline();
		if (heldAt === null) return screenAt;
		return screenAt === null ? heldAt : Math.min(heldAt, screenAt);
	}

	private screenDeadline(): number | null {
		const c = this.screenCandidate;
		if (!c || c.state === "unknown" || c.state === this.screen?.state) {
			return null;
		}
		// An ignored user-opened menu never settles: no deadline is pending.
		if (
			c.state === "waiting" &&
			this.adapter.waitingOnlyAfterWork === true &&
			this.screen?.state === "done"
		) {
			return null;
		}
		return c.firstSeenAt + this.adapter.settle[c.state];
	}
}
