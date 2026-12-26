import { describe, expect, it } from "vitest";
import {
	buildAttentionContext,
	isWorkflowSuppressing,
} from "../../../src/features/terminals/logic/attention-context";
import type { ProcessSession } from "../../../shared/models/process-session";

function process(over: Partial<ProcessSession>): ProcessSession {
	return {
		id: "p1",
		workspaceId: "ws1",
		worktreeId: "wt1",
		terminalSessionId: "t1",
		origin: "adHoc",
		presetId: null,
		label: "claude",
		command: "claude",
		status: "running",
		lastActivityAt: null,
		lastOutputPreview: null,
		exitCode: null,
		pinned: false,
		attentionState: "idle",
		agentAttentionReasons: {},
		agentAttentionClearedAt: null,
		agentDetected: true,
		provider: "claude",
		resumeCommand: null,
		resumePending: false,
		...over,
	};
}

describe("isWorkflowSuppressing", () => {
	it("is true only for a running/paused workflow with a live daemon", () => {
		const lens = (status: string, daemonAlive = true) => ({
			daemonAlive,
			workflow: { status },
		});
		expect(isWorkflowSuppressing(lens("running"))).toBe(true);
		expect(isWorkflowSuppressing(lens("paused"))).toBe(true);
		expect(isWorkflowSuppressing(lens("done"))).toBe(false);
		expect(isWorkflowSuppressing(lens("running", false))).toBe(false);
		expect(isWorkflowSuppressing({ daemonAlive: true, workflow: null })).toBe(
			false,
		);
		expect(isWorkflowSuppressing(undefined)).toBe(false);
	});
});

describe("buildAttentionContext", () => {
	const base = {
		workspaceId: "ws1",
		resync: false,
		visibleProcessIds: [] as string[],
		whisperStates: new Map(),
		worktrees: [],
	};

	it("lists only running, detected agents that have a terminal session", () => {
		const context = buildAttentionContext({
			...base,
			processSessionsById: {
				a: process({ id: "a", terminalSessionId: "t-a" }),
				shell: process({
					id: "shell",
					terminalSessionId: "t-shell",
					agentDetected: false,
					provider: null,
					command: null,
					label: "zsh",
				}),
				exited: process({
					id: "exited",
					terminalSessionId: "t-exited",
					status: "exited",
				}),
				unbound: process({ id: "unbound", terminalSessionId: null }),
			},
		});
		expect(context.agents).toEqual([
			{
				terminalSessionId: "t-a",
				worktreeId: "wt1",
				command: "claude",
				label: "claude",
				provider: "claude",
			},
		]);
	});

	it("maps visible processes to their terminal sessions", () => {
		const context = buildAttentionContext({
			...base,
			visibleProcessIds: ["a", "gone"],
			processSessionsById: {
				a: process({ id: "a", terminalSessionId: "t-a" }),
			},
		});
		expect(context.visibleTerminalSessionIds).toEqual(["t-a"]);
	});

	it("names the worktrees a workflow speaks for and labels worktrees by branch", () => {
		const context = buildAttentionContext({
			...base,
			processSessionsById: {},
			whisperStates: new Map([
				["wt-run", { daemonAlive: true, workflow: { status: "running" } }],
				["wt-done", { daemonAlive: true, workflow: { status: "done" } }],
			]),
			worktrees: [
				{ id: "wt-run", branchName: "feature/login", label: "login" },
				{ id: "wt-detached", branchName: "", label: "detached-dir" },
			],
		});
		expect(context.suppressedWorktreeIds).toEqual(["wt-run"]);
		expect(context.worktreeLabels).toEqual({
			"wt-run": "feature/login",
			"wt-detached": "detached-dir",
		});
	});

	it("is stable across calls so an unchanged context is not republished", () => {
		const input = {
			...base,
			processSessionsById: {
				b: process({ id: "b", terminalSessionId: "t-b" }),
				a: process({ id: "a", terminalSessionId: "t-a" }),
			},
		};
		expect(JSON.stringify(buildAttentionContext(input))).toBe(
			JSON.stringify(
				buildAttentionContext({
					...input,
					processSessionsById: {
						a: input.processSessionsById.a,
						b: input.processSessionsById.b,
					},
				}),
			),
		);
	});
});
