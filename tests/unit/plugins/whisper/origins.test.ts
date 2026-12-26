// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	buildRow,
	createOrigins,
	jumpFor,
} from "../../../../services/plugins/whisper/auto-runs/origins.js";
import { phingooOrigin } from "../../../../shared/contracts/terminal-env.js";
import { makeRun } from "../helpers/make-auto-run-json.js";

const WORKSPACE_NAMES: Record<string, string> = { "ws-1": "desmondos" };
const CLOSED: Record<string, string> = { t3: "ws-1", t4: "ws-removed" };
const origins = createOrigins({
	liveTerminals: [
		{ id: "t1", workspaceId: "ws-1", worktreeId: "wt-1" },
		{ id: "t2", workspaceId: "ws-1", worktreeId: "wt-2" },
		{ id: "t5", workspaceId: "ws-1", worktreeId: "wt-1" },
	],
	agentOf: (id) => (id === "t1" ? "claude" : id === "t5" ? "other" : null),
	closedTerminalWorkspace: (id) => CLOSED[id] ?? null,
	workspaceName: (id) => WORKSPACE_NAMES[id] ?? null,
});
const ws = { workspaceId: "ws-1", name: "desmondos", worktreeId: "wt-9" };

const runWith = (supervisor: string, startedBy: string) =>
	makeRun({
		supervisor: {
			origin: phingooOrigin(supervisor),
			since: "2026-12-09T19:12:00.000Z",
		},
		startedBy: { origin: phingooOrigin(startedBy) },
	});

describe("origins", () => {
	it.each([
		["a live terminal running an agent", "phingoo:t1", "desmondos · claude"],
		[
			"a live terminal with no known agent",
			"phingoo:t2",
			"desmondos · terminal",
		],
		[
			"a live terminal running another agent",
			"phingoo:t5",
			"desmondos · terminal",
		],
		["a closed terminal", "phingoo:t3", "desmondos (closed)"],
		[
			"a closed terminal of a removed workspace",
			"phingoo:t4",
			"a closed terminal",
		],
		[
			"a closed terminal of an unknown workspace",
			"phingoo:t9",
			"a closed terminal",
		],
		["another string", "x".repeat(60), "x".repeat(40)],
		["none", null, "another session"],
	])("display names: %s", (_case, origin, expected) => {
		expect(origins.name(origin)).toBe(expected);
	});

	it("jump steps", () => {
		expect(jumpFor(runWith("t1", "t2"), ws, origins)).toEqual({
			step: 1,
			label: "go to desmondos · claude",
			target: {
				kind: "terminal",
				workspaceId: "ws-1",
				worktreeId: "wt-1",
				terminalSessionId: "t1",
			},
		});
		expect(jumpFor(runWith("t3", "t2"), ws, origins)).toEqual({
			step: 2,
			label: "go to desmondos · terminal (started it)",
			target: {
				kind: "terminal",
				workspaceId: "ws-1",
				worktreeId: "wt-2",
				terminalSessionId: "t2",
			},
		});
		expect(jumpFor(runWith("t3", "t3"), ws, origins)).toEqual({
			step: 3,
			label: "go to desmondos",
			target: { kind: "workspace", workspaceId: "ws-1" },
		});
		expect(jumpFor(runWith("t3", "t3"), null, origins)).toBeNull();
	});

	it("buildRow drops the paths and names both origins", () => {
		const run = makeRun({
			repoRoot: "/Users/me/Dev/ai-cortex/",
			supervisor: null,
			startedBy: { origin: null },
		});
		const row = buildRow(run, ws, origins);
		expect(row.run).not.toHaveProperty("repoRoot");
		expect(row.run).not.toHaveProperty("worktree");
		expect(row.run).not.toHaveProperty("baseCommit");
		expect(row.run.id).toBe(run.id);
		expect(row).toMatchObject({
			repoName: "ai-cortex",
			workspace: ws,
			supervisorName: null,
			startedByName: "another session",
			jump: { step: 3, label: "go to desmondos" },
		});
	});

	it("buildRow keeps the jump target out of the row", () => {
		const row = buildRow(runWith("t1", "t3"), null, origins);
		expect(row.supervisorName).toBe("desmondos · claude");
		expect(row.startedByName).toBe("desmondos (closed)");
		expect(row.jump).toStrictEqual({
			step: 1,
			label: "go to desmondos · claude",
		});
		expect(buildRow(makeRun({ startedBy: null }), null, origins)).toMatchObject(
			{ startedByName: null, jump: null },
		);
	});
});
