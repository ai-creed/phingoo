import type {
	AgentAttentionReason,
	AgentAttentionState,
} from "../../../shared/models/agent-attention.js";
import type { AgentRunState } from "../../../shared/models/agent-run-state.js";
import {
	classifyOutput,
	rankAgentAttention,
	shouldReplaceAgentAttentionReason,
} from "../../../src/features/terminals/logic/agent-attention.js";
import type { LoadedSession, TimelineSpan } from "./replay.js";

// Baseline: the detector Phingoo shipped before this work, run over the same
// recordings. It mirrors `onOutput` / `onExit` in
// src/app/hooks/use-terminal-runtime.ts and the reducer's
// `session/recordProcessOutput` in workspace-state.ts: `classifyOutput` runs
// on every raw pty chunk; a non-null verdict becomes the process's "terminal"
// reason.
//
//  legacy-last     the latest non-null classification is the state. This is
//                  the classifier's own opinion, with no stickiness.
//  legacy-shipped  what the app showed: the terminal reason is only replaced
//                  by an equal or higher-ranked one
//                  (`shouldReplaceAgentAttentionReason`), so "waiting" or
//                  "failed" sticks until the user visits the terminal, which
//                  never happens in a recording. Exit adds the "lifecycle"
//                  reason exactly as onExit does, and the shown state is the
//                  highest-ranked reason (`rankAgentAttention`).
//
// Not scored: the third legacy path, the agent self-reporting through the MCP
// status tool (which switched the classifier off). The recorded agents were
// not asked to call that tool, so these recordings cannot say how accurate
// it was; it also costs model tokens, which the new detector must not.
export type LegacyVariant = "legacy-last" | "legacy-shipped";

export function mapLegacyState(state: AgentAttentionState): AgentRunState {
	switch (state) {
		case "active":
			return "working";
		case "ready":
			return "done";
		case "waiting":
			return "waiting";
		case "failed":
			return "failed";
		default:
			// "idle" (nothing reported yet) and "stale" (a derived overlay the
			// classifier never emits) carry no run state.
			return "unknown";
	}
}

function reason(
	state: AgentAttentionState,
	source: AgentAttentionReason["source"],
	at: number,
): AgentAttentionReason {
	return { state, source, summary: state, nextAction: null, reportedAt: at };
}

export function legacyTimeline(
	session: Pick<LoadedSession, "cast" | "events" | "meta" | "endSec">,
	variant: LegacyVariant,
): TimelineSpan[] {
	type Step =
		| { t: number; order: number; kind: "o"; data: string }
		| { t: number; order: number; kind: "exit"; exitCode: number | null };
	const steps: Step[] = [];
	let order = 0;
	for (const [t, kind, data] of session.cast) {
		if (kind === "o") steps.push({ t, order: order++, kind: "o", data });
	}
	for (const e of session.events) {
		if (e.kind !== "exit") continue;
		const code = (e.data as { exitCode?: unknown } | undefined)?.exitCode;
		steps.push({
			t: (e.ts - session.meta.startedAtMs) / 1000,
			order: order++,
			kind: "exit",
			exitCode: typeof code === "number" ? code : null,
		});
	}
	steps.sort((a, b) => a.t - b.t || a.order - b.order);

	const timeline: TimelineSpan[] = [];
	let open: TimelineSpan = {
		t0: 0,
		t1: 0,
		state: "unknown",
		rule: "legacy.none",
	};
	const show = (state: AgentAttentionState, t: number) => {
		const mapped = mapLegacyState(state);
		if (mapped === open.state) return;
		const at = Math.max(open.t0, t);
		if (at > open.t0) timeline.push({ ...open, t1: at });
		open = { t0: at, t1: at, state: mapped, rule: `legacy.${state}` };
	};

	let terminal: AgentAttentionReason | undefined;
	let lifecycle: AgentAttentionReason | undefined;
	let lastClassified: AgentAttentionState | null = null;
	for (const step of steps) {
		if (step.kind === "o") {
			const classified = classifyOutput(step.data);
			if (classified === null) continue;
			lastClassified = classified;
			const next = reason(classified, "terminal", step.t);
			if (shouldReplaceAgentAttentionReason(terminal, next)) terminal = next;
		} else {
			// onExit: non-zero exit -> lifecycle failed; clean exit after a
			// terminal "ready" promotes it to a lifecycle ready.
			let next: AgentAttentionReason | null = null;
			if (step.exitCode !== null && step.exitCode !== 0) {
				next = reason("failed", "lifecycle", step.t);
			} else if (step.exitCode === 0 && lastClassified === "ready") {
				next = reason("ready", "lifecycle", step.t);
			}
			if (next && shouldReplaceAgentAttentionReason(lifecycle, next)) {
				lifecycle = next;
			}
			if (next && variant === "legacy-last") lastClassified = next.state;
		}
		if (variant === "legacy-last") {
			if (lastClassified !== null) show(lastClassified, step.t);
		} else {
			show(rankAgentAttention({ terminal, lifecycle }, false), step.t);
		}
	}
	const end = Math.max(session.endSec, open.t0);
	timeline.push({ ...open, t1: end });
	return timeline;
}
