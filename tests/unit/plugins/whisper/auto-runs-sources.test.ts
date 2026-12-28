// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { createAutoRunsSources } from "../../../../services/plugins/whisper/auto-runs/app-sources.js";
import { phingooOrigin } from "../../../../shared/contracts/terminal-env.js";
import type { PersistedWorkspaceStateV2 } from "../../../../shared/models/persisted-workspace-state.js";
import type { AutoRun } from "../../../../shared/models/auto-run.js";

const repository = {
	id: "w-live",
	name: "app",
	rootPath: "/repos/app",
	repoId: "repo-1",
};

// Saved under an older id than the one the open registry entry has.
const saved = {
	version: 2,
	restorePreference: "prompt",
	activeWorkspaceId: null,
	workspaceOrder: ["w-saved"],
	workspaces: [
		{
			workspaceId: "w-saved",
			repositoryPath: "/repos/app",
			repoId: "repo-1",
			snapshot: {
				worktreeSessions: [
					{ processSessions: [{ terminalSessionId: "old-term" }] },
				],
			},
		},
	],
} as unknown as PersistedWorkspaceStateV2;

function setup(overrides: { readState?: () => Promise<typeof saved> } = {}) {
	const terminals = {
		listSessions: vi.fn(() => [
			{ id: "live-term", workspaceId: "w-live", worktreeId: "wt-1" },
		]),
		workspaceOf: vi.fn((id: string) => (id === "exited" ? "w-live" : null)),
	};
	return createAutoRunsSources({
		readState: overrides.readState ?? (async () => saved),
		openWorkspaces: () => [{ workspaceId: "w-live", repository }],
		listWorktrees: async () => [
			{
				id: "wt-1",
				repositoryId: "w-live",
				branchName: "main",
				path: "/repos/app",
				label: "main",
				isMain: true,
			},
		],
		terminals,
		agentOf: () => "claude",
	});
}

const nameOf = async (
	sources: ReturnType<typeof setup>,
	terminalSessionId: string,
) => (await sources.origins()).name(phingooOrigin(terminalSessionId));

describe("auto-runs app sources", () => {
	it("names a live terminal and one that exited in this run", async () => {
		const sources = setup();

		expect(await nameOf(sources, "live-term")).toBe("app · claude");
		expect(await nameOf(sources, "exited")).toBe("app (closed)");
	});

	it("names a terminal closed before this run from the saved sessions", async () => {
		const sources = setup();

		expect(await nameOf(sources, "old-term")).toBe("app (closed)");
		expect(await nameOf(sources, "never-seen")).toBe("a closed terminal");
	});

	it("keeps naming when the saved state can't be read", async () => {
		const sources = setup({
			readState: async () => {
				throw new Error("EACCES");
			},
		});

		expect(await nameOf(sources, "live-term")).toBe("app · claude");
		expect(await nameOf(sources, "exited")).toBe("app (closed)");
		expect(await nameOf(sources, "old-term")).toBe("a closed terminal");
	});

	it("builds a row for every run with its workspace and jump", async () => {
		const run = {
			id: "ar_20261226101500_ab12",
			repoRoot: "/repos/app",
			worktree: "/repos/app",
			baseCommit: "abc",
			supervisor: { origin: phingooOrigin("live-term") },
			startedBy: null,
		} as unknown as AutoRun;

		const [row] = await setup().buildRows([run]);

		expect(row.workspace).toEqual({
			workspaceId: "w-live",
			name: "app",
			worktreeId: "wt-1",
		});
		expect(row.supervisorName).toBe("app · claude");
		expect(row.jump).toEqual({ step: 1, label: "go to app · claude" });
		expect(row.run).not.toHaveProperty("worktree");
	});

	it("does not hide a failed read behind rows without a workspace", async () => {
		const sources = setup({
			readState: async () => {
				throw new Error("EACCES");
			},
		});

		await expect(sources.buildRows([])).rejects.toThrow("EACCES");
	});
});
