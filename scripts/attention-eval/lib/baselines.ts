// What Phingoo's regex detector says about a recording. It mirrors `onOutput`
// and `onExit` in src/app/hooks/use-terminal-runtime.ts for an agent process
// that does not report its own state, which is what was recorded.
//
//   regex-shipped    what the app shows: a terminal reason is replaced only by
//                    one ranked at least as high, so "waiting" holds until the
//                    user visits the terminal, which no recording does
//   regex-last-only  the classifier's latest opinion, with nothing held
import type {
	AgentAttentionReason,
	AgentAttentionState,
} from "../../../shared/models/agent-attention.js";
import {
	classifyOutput,
	rankAgentAttention,
	shouldReplaceAgentAttentionReason,
} from "../../../src/features/terminals/logic/agent-attention.js";
import type { RecordedSession } from "./corpus.js";
import type { PredictedEntry } from "./replay.js";

const CAPABILITY: Record<AgentAttentionState, PredictedEntry["capability"]> = {
	active: "working",
	waiting: "waiting",
	ready: "ready",
	failed: "failed",
	// Never produced by the classifier or by an exit.
	idle: "unknown",
	stale: "unknown",
};

/** The app's default; it hands the classifier one batch, not one PTY chunk. */
export const OUTPUT_BATCH_WINDOW_MS = 16;
/** A batch this long is sent without waiting for its window. */
const OUTPUT_BATCH_CAP = 256 * 1024;

type Step = { at: number } & (
	| { kind: "o"; data: string }
	| { kind: "exit"; exitCode: number | null }
);

/** The output as `OutputBatcher` would have passed it on. */
function batches(s: RecordedSession): { at: number; data: string }[] {
	const out: { at: number; data: string }[] = [];
	let data = "";
	let dueAt = 0;
	const flush = (at: number) => {
		if (data) out.push({ at, data });
		data = "";
	};
	for (const [seconds, code, chunk] of s.cast) {
		if (code !== "o") continue;
		const at = Math.round(seconds * 1e6) / 1e3;
		if (at >= dueAt) flush(dueAt);
		if (!data) dueAt = at + OUTPUT_BATCH_WINDOW_MS;
		data += chunk;
		if (data.length >= OUTPUT_BATCH_CAP) flush(at);
	}
	flush(dueAt);
	return out;
}

function stepsOf(s: RecordedSession): Step[] {
	const exits: Step[] = [];
	for (const event of s.events) {
		if (event.kind !== "exit") continue;
		const code = (event.data as { exitCode?: unknown } | undefined)?.exitCode;
		exits.push({
			at: event.ts - s.startedAtMs,
			kind: "exit",
			exitCode: typeof code === "number" ? code : null,
		});
	}
	// An exit sends the open batch first.
	const firstExit = Math.min(...exits.map((step) => step.at));
	const output: Step[] = batches(s).map(({ at, data }) => ({
		at:
			at > firstExit && at - OUTPUT_BATCH_WINDOW_MS <= firstExit
				? firstExit
				: at,
		kind: "o",
		data,
	}));
	return [...output, ...exits].sort((a, b) => a.at - b.at);
}

export function regexEntries(
	s: RecordedSession,
	variant: "regex-shipped" | "regex-last-only",
): PredictedEntry[] {
	const entries: PredictedEntry[] = [];
	let shown: AgentAttentionState = "idle";
	let terminal: AgentAttentionReason | undefined;
	let lifecycle: AgentAttentionReason | undefined;
	let latest: AgentAttentionState | null = null;

	for (const step of stepsOf(s)) {
		const reason = (
			state: AgentAttentionState,
			source: AgentAttentionReason["source"],
		): AgentAttentionReason => ({
			state,
			source,
			summary: state,
			nextAction: null,
			reportedAt: step.at,
		});
		if (step.kind === "o") {
			const classified = classifyOutput(step.data);
			if (classified === null) continue;
			latest = classified;
			const next = reason(classified, "terminal");
			if (shouldReplaceAgentAttentionReason(terminal, next)) terminal = next;
		} else {
			let next: AgentAttentionReason | null = null;
			if (step.exitCode !== null && step.exitCode !== 0) {
				next = reason("failed", "lifecycle");
			} else if (step.exitCode === 0 && latest === "ready") {
				next = reason("ready", "lifecycle");
			}
			if (!next) continue;
			if (shouldReplaceAgentAttentionReason(lifecycle, next)) lifecycle = next;
			latest = next.state;
		}
		const state: AgentAttentionState =
			variant === "regex-last-only"
				? (latest ?? "idle")
				: rankAgentAttention({ terminal, lifecycle }, false);
		if (state === shown) continue;
		shown = state;
		entries.push({
			sessionId: s.id,
			turn: null,
			capability: CAPABILITY[state],
			atMs: step.at,
			rule: `regex.${state}`,
		});
	}
	return entries;
}
