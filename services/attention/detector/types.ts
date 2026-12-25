// Pure contracts of the attention detector. Nothing under
// `services/attention/detector/` may import Node, Electron or xterm: the same
// code runs in Electron main, in the standalone notifier, in the benchmark
// harness and in a browser page.
import type {
	AgentRunState,
	AgentRunStateSource,
} from "../../../shared/models/agent-run-state.js";

export type {
	AgentRunState,
	AgentRunStateSource,
	AgentRunVerdict,
} from "../../../shared/models/agent-run-state.js";

/**
 * What a person would see in the terminal right now: the rendered viewport,
 * not the byte stream. Reading the rendered screen (after cursor moves,
 * redraws and clears have been applied) is what makes a spinner that is
 * repainted in place distinguishable from the same words scrolling past in
 * a test log.
 */
export type ScreenFrame = {
	cols: number;
	rows: number;
	/** Viewport lines top to bottom, right-trimmed. Length === rows. */
	lines: readonly string[];
	cursorRow: number;
	cursorCol: number;
	altScreen: boolean;
	/** Terminal title set by the program (OSC 0/2), if known. */
	title: string | null;
};

export type ScreenReading = {
	/** "unknown" means: nothing on this screen is recognized. */
	state: AgentRunState;
	/** Stable rule id, `<adapter>.<rule>`; shows up in scores and diagnostics. */
	rule: string;
	detail: string | null;
};

/**
 * A normalized event from an agent's hooks or transcript. Every CLI's own
 * event names map onto this small vocabulary (see `hooks/`).
 */
export type AgentSignalKind =
	| "session-start"
	| "turn-start" // the user submitted a prompt
	| "tool-start"
	| "tool-end"
	| "needs-input" // blocked on a user decision
	| "turn-end" // the agent finished its turn
	| "error"
	| "session-end";

export type AgentSignal = {
	source: Extract<AgentRunStateSource, "hook" | "transcript" | "terminal">;
	kind: AgentSignalKind;
	at: number;
	detail: string | null;
	/**
	 * A report that only introduces the agent: believed while the detector
	 * knows nothing yet (verdict `unknown`), ignored once anything has been
	 * seen. Set for a terminal's first `idle` report (see terminal-state.ts).
	 */
	tentative?: boolean;
};

/** Per-state time a screen reading must hold before it is believed (ms). */
export type SettleTimes = Record<Exclude<AgentRunState, "unknown">, number>;

export interface AgentAdapter {
	/** Stable id, also the benchmark's CLI key: "claude", "codex", ... */
	readonly id: string;
	readonly label: string;
	/** Executable names, for command-position matching. */
	readonly binaries: readonly string[];
	/** Loose match against a terminal title when no command is known. */
	readonly titlePattern: RegExp | null;
	readonly settle: SettleTimes;
	/**
	 * When true, a `waiting` screen that appears while the agent is idle at
	 * its prompt (settled `done`, no `working` since) is not believed: an idle
	 * agent cannot raise a dialog, so that menu was opened by the user (a
	 * slash-command picker). Hooks can still report `needs-input`.
	 */
	readonly waitingOnlyAfterWork?: boolean;
	readScreen(frame: ScreenFrame): ScreenReading;
}
