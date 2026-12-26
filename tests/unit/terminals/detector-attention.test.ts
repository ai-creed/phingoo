import { describe, expect, it } from "vitest";
import {
	detectorVerdictToReason,
	externalVerdictToReason,
	isLiveDetectorState,
} from "../../../src/features/terminals/logic/detector-attention";
import type { AgentRunVerdict } from "../../../shared/models/agent-run-state";

const verdict = (over: Partial<AgentRunVerdict>): AgentRunVerdict => ({
	state: "working",
	since: 10,
	source: "screen",
	rule: "claude.spinner",
	detail: null,
	...over,
});

describe("detectorVerdictToReason", () => {
	it("maps working/waiting/done/failed onto active/waiting/ready/failed", () => {
		const map = (state: AgentRunVerdict["state"]) =>
			detectorVerdictToReason({ verdict: verdict({ state }), hadTurn: true }, 5)
				?.state;
		expect(map("working")).toBe("active");
		expect(map("waiting")).toBe("waiting");
		expect(map("done")).toBe("ready");
		expect(map("failed")).toBe("failed");
	});

	it("carries the question as the summary and stamps source + time", () => {
		expect(
			detectorVerdictToReason(
				{
					verdict: verdict({
						state: "waiting",
						detail: "Do you want to proceed?",
					}),
					hadTurn: true,
				},
				1234,
			),
		).toEqual({
			state: "waiting",
			source: "detector",
			summary: "Do you want to proceed?",
			nextAction: null,
			reportedAt: 1234,
		});
	});

	it("uses a plain default summary when the verdict has no detail", () => {
		expect(
			detectorVerdictToReason(
				{ verdict: verdict({ state: "waiting" }), hadTurn: true },
				1,
			)?.summary,
		).toBe("waiting for your answer");
	});

	it("reads done-before-any-turn as idle, not ready", () => {
		expect(
			detectorVerdictToReason(
				{ verdict: verdict({ state: "done" }), hadTurn: false },
				1,
			)?.state,
		).toBe("idle");
	});

	it("has no reason for unknown (the legacy classifier takes over)", () => {
		expect(
			detectorVerdictToReason(
				{
					verdict: verdict({ state: "unknown", source: "none" }),
					hadTurn: true,
				},
				1,
			),
		).toBeNull();
	});

	it("leaves pty exits to the renderer's own lifecycle handling", () => {
		expect(
			detectorVerdictToReason(
				{
					verdict: verdict({ state: "failed", source: "lifecycle" }),
					hadTurn: true,
				},
				1,
			),
		).toBeNull();
	});
});

describe("isLiveDetectorState", () => {
	it("treats waiting/active/idle as live and ready/failed as acknowledgeable", () => {
		expect(isLiveDetectorState("waiting")).toBe(true);
		expect(isLiveDetectorState("active")).toBe(true);
		expect(isLiveDetectorState("idle")).toBe(true);
		expect(isLiveDetectorState("ready")).toBe(false);
		expect(isLiveDetectorState("failed")).toBe(false);
	});
});

describe("externalVerdictToReason", () => {
	const event = (
		over: Partial<Parameters<typeof externalVerdictToReason>[0]> = {},
	) => ({
		verdict: verdict({ state: "waiting", source: "hook", detail: null }),
		hadTurn: true,
		agentLabel: "Claude Code",
		sessionCount: 1,
		...over,
	});

	it("is a detector reason whose summary says it is external", () => {
		expect(externalVerdictToReason(event(), 7)).toEqual({
			state: "waiting",
			source: "detector",
			summary: "external Claude Code: waiting for your answer",
			nextAction: null,
			reportedAt: 7,
		});
		expect(
			externalVerdictToReason(
				event({
					verdict: verdict({
						state: "waiting",
						detail: "Permission needed: Bash",
					}),
				}),
				7,
			)?.summary,
		).toBe("external Claude Code: Permission needed: Bash");
	});

	it("mentions the other external agents in the same worktree", () => {
		expect(
			externalVerdictToReason(event({ sessionCount: 3, agentLabel: "" }), 7)
				?.summary,
		).toBe("external agent (+2 more): waiting for your answer");
	});

	it("uses the same state mapping, including done before any turn", () => {
		const state = (s: AgentRunVerdict["state"], hadTurn = true) =>
			externalVerdictToReason(
				event({ verdict: verdict({ state: s }), hadTurn }),
				1,
			)?.state;
		expect(state("working")).toBe("active");
		expect(state("done")).toBe("ready");
		expect(state("done", false)).toBe("idle");
		expect(state("failed")).toBe("failed");
	});

	it("is null when no external agent is left", () => {
		expect(
			externalVerdictToReason(
				event({ verdict: verdict({ state: "unknown", source: "none" }) }),
				1,
			),
		).toBeNull();
	});
});
