import type {
	AttentionExternalVerdictEvent,
	AttentionVerdictEvent,
} from "../../../../shared/contracts/events";
import type {
	AgentAttentionReason,
	AgentAttentionState,
} from "../../../../shared/models/agent-attention";
import type { AgentRunState } from "../../../../shared/models/agent-run-state";

// Maps a verdict of the main-process attention detector onto the renderer's
// existing reason model (source "detector"). Spec:
// docs/superpowers/specs/2026-12-25-attention-detector-design.md §5.

const STATE_MAP: Record<
	Exclude<AgentRunState, "unknown">,
	AgentAttentionState
> = {
	working: "active",
	waiting: "waiting",
	done: "ready",
	failed: "failed",
};

const DEFAULT_SUMMARY: Record<AgentAttentionState, string> = {
	active: "working",
	waiting: "waiting for your answer",
	ready: "turn finished",
	failed: "stopped on an error",
	idle: "at the prompt",
	stale: "quiet",
};

/**
 * The detector reason for one verdict, or `null` when the detector has no
 * opinion to show:
 * - `unknown`: nothing recognized yet, or the detector withdrew (switched to
 *   "legacy", session untracked) — the legacy classifier takes over again.
 * - a `lifecycle` verdict: the pty exited; the renderer's own exit handling
 *   already owns that (lifecycle reasons, exited row).
 *
 * `done` maps to `ready` only once the agent has actually run a turn; an agent
 * sitting at its first prompt is `idle`, not "ready for review".
 */
export function detectorVerdictToReason(
	event: Pick<AttentionVerdictEvent, "verdict" | "hadTurn">,
	now: number,
): AgentAttentionReason | null {
	const { verdict } = event;
	if (verdict.state === "unknown" || verdict.source === "lifecycle") {
		return null;
	}
	const state: AgentAttentionState =
		verdict.state === "done" && !event.hadTurn
			? "idle"
			: STATE_MAP[verdict.state];
	return {
		state,
		source: "detector",
		summary: verdict.detail ?? DEFAULT_SUMMARY[state],
		nextAction: null,
		reportedAt: now,
	};
}

/**
 * The reason for an agent that runs OUTSIDE the app's terminals, in this
 * worktree's directory. Same source and same state mapping as an in-app
 * agent; the summary says that it is external (and which CLI), because no
 * terminal row in the app belongs to it. `null` when no such agent is left.
 */
export function externalVerdictToReason(
	event: Pick<
		AttentionExternalVerdictEvent,
		"verdict" | "hadTurn" | "agentLabel" | "sessionCount"
	>,
	now: number,
): AgentAttentionReason | null {
	const reason = detectorVerdictToReason(event, now);
	if (!reason) return null;
	const who = `external ${event.agentLabel || "agent"}`;
	const others =
		event.sessionCount > 1 ? ` (+${event.sessionCount - 1} more)` : "";
	return { ...reason, summary: `${who}${others}: ${reason.summary}` };
}

/**
 * Detector states that describe what the agent is doing RIGHT NOW. Viewing
 * the process does not make them go away (an unanswered permission prompt is
 * still unanswered); only the detector's next verdict does. `ready`/`failed`
 * are acknowledgeable results.
 */
export function isLiveDetectorState(state: AgentAttentionState): boolean {
	return state === "waiting" || state === "active" || state === "idle";
}
