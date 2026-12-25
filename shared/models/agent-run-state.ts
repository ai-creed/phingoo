// Canonical run state of one coding-agent session, as the attention detector
// reads it from the agent's own surfaces (hooks, rendered screen, transcript).
// The agent never has to report it, so detection costs zero model tokens.
//
// Definitions (the benchmark labels use exactly these):
// - working: the agent's turn is in progress (model call, tool run, streaming).
// - waiting: the agent is blocked on a specific decision only the user can
//   make before it can continue (permission, choice, trust, login prompts).
// - done:    the agent's turn ended and control is back at its input prompt.
// - failed:  the turn or the process ended on an error the agent did not
//   recover from (API error screen, crash, non-zero exit).
// - unknown: nothing recognizable has been observed yet.
export type AgentRunState =
	| "working"
	| "waiting"
	| "done"
	| "failed"
	| "unknown";

export const AGENT_RUN_STATES: readonly AgentRunState[] = [
	"working",
	"waiting",
	"done",
	"failed",
	"unknown",
] as const;

/** Where the detector's current verdict came from. */
export type AgentRunStateSource =
	| "hook"
	| "screen"
	| "transcript"
	// The agent's own state report written to the terminal (OSC 7501).
	| "terminal"
	| "lifecycle"
	| "none";

export type AgentRunVerdict = {
	state: AgentRunState;
	/** Epoch ms at which this state began, as best the evidence shows. */
	since: number;
	source: AgentRunStateSource;
	/** Stable id of the rule that produced it, e.g. "claude.permission". */
	rule: string;
	/** Human text for notifications: the question asked, the error line. */
	detail: string | null;
};
