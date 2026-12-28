import { describe, expect, it } from "vitest";
import { DEFAULT_COMMAND_PRESETS } from "../../../shared/models/command-preset";
import {
	buildSavedWorkspace,
	buildWorkspaceSnapshot,
	findSavedWorkspaceMatch,
	relocateSnapshot,
	shouldReattachSnapshot,
} from "../../../src/features/workspace/logic/workspace-persistence";
import {
	createWorkspaceState,
	workspaceReducer,
} from "../../../src/features/workspace/logic/workspace-state";
import {
	PersistedProcessSessionSchema,
	PersistedWorkspaceStateSchema,
	WorkspaceSnapshotSchema,
} from "../../../shared/models/persisted-workspace-state";
import type { WorkspaceSnapshot } from "../../../shared/models/persisted-workspace-state";

it("serializes multiple workspaces into one persisted file", () => {
	const parsed = PersistedWorkspaceStateSchema.parse({
		version: 2,
		restorePreference: "prompt",
		activeWorkspaceId: "ws-a",
		workspaceOrder: ["ws-a", "ws-b"],
		workspaces: [
			{
				workspaceId: "ws-a",
				repositoryPath: "/repo-a",
				repoId: "repo-id-a",
				snapshot: {
					repositoryPath: "/repo-a",
					repoId: "repo-id-a",
					selectedWorktreeId: null,
					commandPresets: [],
					worktreeSessions: [],
				},
			},
		],
	});

	if (parsed.version !== 2) {
		throw new Error("expected v2 persisted state");
	}
	expect(parsed.workspaceOrder).toEqual(["ws-a", "ws-b"]);
});

describe("buildWorkspaceSnapshot", () => {
	it("serializes only restore-worthy workspace state", () => {
		let state = createWorkspaceState([
			{
				id: "main",
				repositoryId: "repo-1",
				branchName: "main",
				path: "/repo",
				label: "main",
				isMain: true,
			},
		]);
		state = workspaceReducer(state, {
			type: "session/registerProcess",
			worktreeId: "main",
			process: {
				id: "process-1",
				workspaceId: "workspace-1",
				worktreeId: "main",
				terminalSessionId: "terminal-live",
				origin: "adHoc",
				presetId: null,
				label: "shell 1",
				command: null,
				status: "running",
				lastActivityAt: 1234,
				lastOutputPreview: null,
				exitCode: null,
				pinned: false,
				attentionState: "actionRequired",
				agentAttentionReasons: {},
				agentAttentionClearedAt: null,
				agentDetected: false,
				provider: null,
				resumeCommand: null,
				resumePending: false,
			},
		});
		state = workspaceReducer(state, {
			type: "session/setNote",
			worktreeId: "main",
			note: "resume here",
		});

		const snapshot = buildWorkspaceSnapshot("/repo", null, state);

		expect(snapshot.worktreeSessions[0]?.processSessions[0]).not.toHaveProperty(
			"lastOutputPreview",
		);

		expect(snapshot).toEqual({
			repositoryPath: "/repo",
			repoId: null,
			selectedWorktreeId: "main",
			commandPresets: DEFAULT_COMMAND_PRESETS,
			worktreeSessions: [
				{
					worktreeId: "main",
					title: "",
					note: "resume here",
					reviewMode: "files",
					viewerOpen: false,
					viewerFull: false,
					filesPaneMode: "files",
					viewerMode: "file",
					selectedFilePath: null,
					selectedChangedFilePath: null,
					selectedCommitSha: null,
					selectedCommitFilePath: null,
					activeProcessSessionId: "process-1",
					terminalLayoutId: "1",
					slotProcessIds: ["process-1"],
					reviewSidebarWidth: 280,
					reviewedFiles: [],
					reviewOverviewExpanded: false,
					nextAdHocNumber: 2,
					processSessions: [
						{
							id: "process-1",
							origin: "adHoc",
							presetId: null,
							label: "shell 1",
							command: null,
							pinned: false,
							terminalSessionId: "terminal-live",
							resumeCommand: null,
						},
					],
				},
			],
		});
	});

	it("returns empty worktreeSessions and null selectedWorktreeId for empty state", () => {
		const snapshot = buildWorkspaceSnapshot(
			"/repo",
			null,
			createWorkspaceState([]),
		);
		expect(snapshot.commandPresets).toEqual(DEFAULT_COMMAND_PRESETS);
		expect(snapshot.worktreeSessions).toEqual([]);
		expect(snapshot.selectedWorktreeId).toBeNull();
	});

	it("round-trips resumeCommand", () => {
		let state = createWorkspaceState([
			{
				id: "main",
				repositoryId: "repo-1",
				branchName: "main",
				path: "/repo",
				label: "main",
				isMain: true,
			},
		]);
		state = workspaceReducer(state, {
			type: "session/registerProcess",
			worktreeId: "main",
			process: {
				id: "process-1",
				workspaceId: "workspace-1",
				worktreeId: "main",
				terminalSessionId: "terminal-live",
				origin: "adHoc",
				presetId: null,
				label: "shell 1",
				command: null,
				status: "running",
				lastActivityAt: null,
				lastOutputPreview: null,
				exitCode: null,
				pinned: false,
				attentionState: "idle",
				agentAttentionReasons: {},
				agentAttentionClearedAt: null,
				agentDetected: false,
				provider: null,
				resumeCommand: "claude --resume abc",
				resumePending: false,
			},
		});

		const snap = buildWorkspaceSnapshot("/repo", null, state);

		expect(snap.worktreeSessions[0].processSessions[0].resumeCommand).toBe(
			"claude --resume abc",
		);
	});
});

describe("PersistedProcessSessionSchema", () => {
	it("old persisted snapshots parse with resumeCommand defaulting to null", () => {
		const parsed = PersistedProcessSessionSchema.parse({
			id: "p1",
			origin: "adHoc",
			presetId: null,
			label: "zsh",
			command: null,
			pinned: false,
		});
		expect(parsed.resumeCommand).toBe(null);
	});
});

it("serializes commit review selections into the workspace snapshot", () => {
	let state = createWorkspaceState([
		{
			id: "feature-a",
			repositoryId: "repo-1",
			branchName: "feature-a",
			path: "/repo/.worktrees/feature-a",
			label: "feature-a",
			isMain: false,
		},
	]);
	state = workspaceReducer(state, {
		type: "session/selectCommit",
		worktreeId: "feature-a",
		sha: "abc1234",
	});
	state = workspaceReducer(state, {
		type: "session/selectCommitFile",
		worktreeId: "feature-a",
		relativePath: "src/index.ts",
	});

	expect(
		buildWorkspaceSnapshot("/repo", null, state).worktreeSessions[0],
	).toMatchObject({
		selectedCommitSha: "abc1234",
		selectedCommitFilePath: "src/index.ts",
		reviewMode: "commits",
		filesPaneMode: "files",
		viewerMode: "commit",
	});
});

it("serializes repoId into the workspace snapshot", () => {
	const state = createWorkspaceState([
		{
			id: "main",
			repositoryId: "repo-1",
			branchName: "main",
			path: "/repo",
			label: "main",
			isMain: true,
		},
	]);

	expect(buildWorkspaceSnapshot("/repo", "repo-id-123", state)).toMatchObject({
		repositoryPath: "/repo",
		repoId: "repo-id-123",
	});
});

it("defaults repoId to null for older snapshots", () => {
	const parsed = PersistedWorkspaceStateSchema.parse({
		version: 1,
		restorePreference: "prompt",
		snapshot: {
			repositoryPath: "/repo",
			selectedWorktreeId: null,
			commandPresets: [],
			worktreeSessions: [],
		},
	});

	if (parsed.version !== 1) {
		throw new Error("expected v1 persisted state");
	}
	expect(parsed.snapshot?.repoId).toBeNull();
});

it("keeps older phase-5 snapshots readable by defaulting commit fields to null", () => {
	const parsed = PersistedWorkspaceStateSchema.parse({
		version: 1,
		restorePreference: "prompt",
		snapshot: {
			repositoryPath: "/repo",
			selectedWorktreeId: "feature-a",
			commandPresets: [],
			worktreeSessions: [
				{
					worktreeId: "feature-a",
					note: "",
					reviewMode: "files",
					filesPaneMode: "files",
					viewerMode: "file",
					selectedFilePath: null,
					selectedChangedFilePath: null,
					activeProcessSessionId: null,
					nextAdHocNumber: 1,
					processSessions: [],
				},
			],
		},
	});

	if (parsed.version !== 1) {
		throw new Error("expected v1 persisted state");
	}
	expect(parsed.snapshot?.worktreeSessions[0]?.selectedCommitSha).toBeNull();
	expect(
		parsed.snapshot?.worktreeSessions[0]?.selectedCommitFilePath,
	).toBeNull();
});

it("defaults terminalSessionId to null for older snapshots without it", () => {
	const parsed = PersistedWorkspaceStateSchema.parse({
		version: 1,
		restorePreference: "prompt",
		snapshot: {
			repositoryPath: "/repo",
			selectedWorktreeId: "main",
			commandPresets: [],
			worktreeSessions: [
				{
					worktreeId: "main",
					note: "",
					reviewMode: "files",
					filesPaneMode: "files",
					viewerMode: "file",
					selectedFilePath: null,
					selectedChangedFilePath: null,
					activeProcessSessionId: null,
					nextAdHocNumber: 1,
					processSessions: [
						{
							id: "p1",
							origin: "adHoc",
							presetId: null,
							label: "shell 1",
							command: null,
							pinned: false,
						},
					],
				},
			],
		},
	});

	if (parsed.version !== 1) {
		throw new Error("expected v1 persisted state");
	}
	expect(
		parsed.snapshot?.worktreeSessions[0]?.processSessions[0]?.terminalSessionId,
	).toBeNull();
});

it("preserves terminalSessionId when present in persisted data", () => {
	const parsed = PersistedWorkspaceStateSchema.parse({
		version: 2,
		restorePreference: "prompt",
		activeWorkspaceId: "ws-a",
		workspaceOrder: ["ws-a"],
		workspaces: [
			{
				workspaceId: "ws-a",
				repositoryPath: "/repo",
				repoId: null,
				snapshot: {
					repositoryPath: "/repo",
					selectedWorktreeId: "main",
					commandPresets: [],
					worktreeSessions: [
						{
							worktreeId: "main",
							note: "",
							reviewMode: "files",
							filesPaneMode: "files",
							viewerMode: "file",
							selectedFilePath: null,
							selectedChangedFilePath: null,
							activeProcessSessionId: "p1",
							nextAdHocNumber: 2,
							processSessions: [
								{
									id: "p1",
									origin: "adHoc",
									presetId: null,
									label: "shell 1",
									command: "claude",
									pinned: false,
									terminalSessionId: "term-abc",
								},
							],
						},
					],
				},
			},
		],
	});

	if (parsed.version !== 2) {
		throw new Error("expected v2 persisted state");
	}
	expect(
		parsed.workspaces[0].snapshot.worktreeSessions[0].processSessions[0]
			.terminalSessionId,
	).toBe("term-abc");
});

it("includes terminalSessionId in buildWorkspaceSnapshot output", () => {
	let state = createWorkspaceState([
		{
			id: "main",
			repositoryId: "repo-1",
			branchName: "main",
			path: "/repo",
			label: "main",
			isMain: true,
		},
	]);
	state = workspaceReducer(state, {
		type: "session/registerProcess",
		worktreeId: "main",
		process: {
			id: "process-1",
			workspaceId: "workspace-1",
			worktreeId: "main",
			terminalSessionId: "terminal-live-123",
			origin: "adHoc",
			presetId: null,
			label: "shell 1",
			command: "claude",
			status: "running",
			lastActivityAt: 1234,
			lastOutputPreview: null,
			exitCode: null,
			pinned: false,
			attentionState: "idle",
			agentAttentionReasons: {},
			agentAttentionClearedAt: null,
			agentDetected: false,
			provider: null,
			resumeCommand: null,
			resumePending: false,
		},
	});

	const snapshot = buildWorkspaceSnapshot("/repo", null, state);

	expect(
		snapshot.worktreeSessions[0].processSessions[0].terminalSessionId,
	).toBe("terminal-live-123");
});

function makeMinimalSnapshot(
	overrides: Partial<WorkspaceSnapshot> = {},
): WorkspaceSnapshot {
	return {
		repositoryPath: "/repo",
		repoId: null,
		selectedWorktreeId: null,
		commandPresets: [],
		worktreeSessions: [],
		...overrides,
	};
}

describe("shouldReattachSnapshot", () => {
	it("returns true when both repoIds match", () => {
		expect(
			shouldReattachSnapshot(
				{ repoId: "id-1", name: "repo" },
				makeMinimalSnapshot({ repoId: "id-1" }),
			),
		).toBe(true);
	});

	it("returns false when repoIds differ", () => {
		expect(
			shouldReattachSnapshot(
				{ repoId: "id-1", name: "repo" },
				makeMinimalSnapshot({ repoId: "id-2" }),
			),
		).toBe(false);
	});

	it("returns false when snapshot has repoId but repo does not", () => {
		expect(
			shouldReattachSnapshot(
				{ repoId: null, name: "repo" },
				makeMinimalSnapshot({ repoId: "id-1" }),
			),
		).toBe(false);
	});

	it("returns false when repo has repoId but snapshot does not", () => {
		expect(
			shouldReattachSnapshot(
				{ repoId: "id-1", name: "repo" },
				makeMinimalSnapshot({ repoId: null }),
			),
		).toBe(false);
	});

	it("falls back to basename match when neither has repoId", () => {
		expect(
			shouldReattachSnapshot(
				{ repoId: null, name: "my-repo" },
				makeMinimalSnapshot({
					repositoryPath: "/home/user/my-repo",
					repoId: null,
				}),
			),
		).toBe(true);
	});

	it("returns false on basename mismatch when neither has repoId", () => {
		expect(
			shouldReattachSnapshot(
				{ repoId: null, name: "different-repo" },
				makeMinimalSnapshot({
					repositoryPath: "/home/user/my-repo",
					repoId: null,
				}),
			),
		).toBe(false);
	});

	it("returns false for null snapshot", () => {
		expect(shouldReattachSnapshot({ repoId: "id-1", name: "repo" }, null)).toBe(
			false,
		);
	});
});

function makeSession(
	worktreeId: string,
	note = "",
): WorkspaceSnapshot["worktreeSessions"][number] {
	return {
		worktreeId,
		title: "",
		note,
		reviewMode: "files",
		viewerOpen: false,
		viewerFull: false,
		filesPaneMode: "files",
		viewerMode: "file",
		selectedFilePath: null,
		selectedChangedFilePath: null,
		selectedCommitSha: null,
		selectedCommitFilePath: null,
		reviewSidebarWidth: 280,
		reviewedFiles: [],
		reviewOverviewExpanded: false,
		activeProcessSessionId: null,
		nextAdHocNumber: 1,
		processSessions: [],
	};
}

describe("relocateSnapshot", () => {
	const wasIn = (repositoryPath: string, ...worktreeIds: string[]) =>
		makeMinimalSnapshot({
			repositoryPath,
			selectedWorktreeId: worktreeIds.at(-1),
			worktreeSessions: worktreeIds.map((id) => makeSession(id, `in ${id}`)),
		});
	/** As git lists them: the main worktree first. */
	const listed = (...ids: string[]) =>
		ids.map((id, index) => ({ id, isMain: index === 0 }));
	const open = (
		saved: WorkspaceSnapshot,
		rootPath: string,
		worktrees: ReturnType<typeof listed>,
		repoId: string | null = null,
		isSameWorkspace = true,
	) =>
		relocateSnapshot(saved, { rootPath, repoId }, worktrees, isSameWorkspace);
	type Move = [
		name: string,
		saved: WorkspaceSnapshot,
		rootPath: string,
		worktrees: ReturnType<typeof listed>,
		ids: string[],
	];
	const expectIds = (...[, saved, rootPath, worktrees, ids]: Move) => {
		const { snapshot, movedIds } = open(saved, rootPath, worktrees);

		expect(snapshot.repositoryPath).toBe(rootPath);
		expect(snapshot.selectedWorktreeId).toBe(ids.at(-1));
		expect(snapshot.worktreeSessions).toEqual(
			saved.worktreeSessions.map((session, index) => ({
				...session,
				worktreeId: ids[index],
			})),
		);
		expect(movedIds).toEqual(
			Object.fromEntries(
				saved.worktreeSessions
					.map(({ worktreeId }, index) => [worktreeId, ids[index]])
					.filter(([before, after]) => before !== after),
			),
		);
	};

	it.each<Move>([
		[
			"worktrees inside the repository",
			wasIn("/old", "/old", "/old/f"),
			"/new",
			listed("/new", "/new/f"),
			["/new", "/new/f"],
		],
		[
			"a worktree that is gone",
			wasIn("/old", "/old", "/old/f"),
			"/new",
			listed("/new"),
			["/new", "/new/f"],
		],
		[
			"no worktree that git still lists at its old path",
			wasIn("/old", "/old", "/old/f"),
			"/new",
			listed("/new", "/old/f"),
			["/new", "/old/f"],
		],
		[
			"no worktree in a folder of its own, however alike its name",
			wasIn("/old", "/old", "/older/f"),
			"/new",
			listed("/new", "/older/f"),
			["/new", "/older/f"],
		],
		[
			"no worktree to where another one has a session",
			wasIn("/old", "/old", "/new/f", "/old/f"),
			"/new",
			listed("/new", "/new/f"),
			["/new", "/new/f", "/old/f"],
		],
		[
			"both when it was saved at the linked one",
			wasIn("/old/f", "/old", "/old/f"),
			"/new",
			listed("/new", "/new/f"),
			["/new", "/new/f"],
		],
		[
			"both when it is opened at the linked one",
			wasIn("/old", "/old", "/old/f"),
			"/new/f",
			listed("/new", "/new/f"),
			["/new", "/new/f"],
		],
	])("moves with its repository %s", expectIds);

	it.each<Move>([
		[
			"it was moved by itself",
			wasIn("/repos/B-f", "/repos/B", "/repos/B-f"),
			"/repos/C-f",
			listed("/repos/B", "/repos/C-f"),
			["/repos/B", "/repos/C-f"],
		],
		[
			"the folder that holds it and the main one was renamed",
			wasIn("/repos/B-f", "/repos/B", "/repos/B-f"),
			"/work/B-f",
			listed("/work/B", "/work/B-f"),
			["/work/B", "/work/B-f"],
		],
		[
			"its bare repository was renamed",
			wasIn("/repos/B/main", "/repos/B/.bare", "/repos/B/main"),
			"/repos/C/main",
			listed("/repos/C/.bare", "/repos/C/main"),
			["/repos/C/.bare", "/repos/C/main"],
		],
	])("follows the linked worktree it was saved at when %s", expectIds);

	it.each<Move>([
		[
			"goes along",
			wasIn("/r/B-f", "/r/B", "/r/B-f", "/r/B-f/.worktrees/g"),
			"/r/C-f",
			listed("/r/B", "/r/C-f", "/r/C-f/.worktrees/g"),
			["/r/B", "/r/C-f", "/r/C-f/.worktrees/g"],
		],
		[
			"goes along when the repository has moved too",
			wasIn("/old/f", "/old", "/old/f", "/old/f/.worktrees/g"),
			"/new/h",
			listed("/new", "/new/h", "/new/h/.worktrees/g"),
			["/new", "/new/h", "/new/h/.worktrees/g"],
		],
		[
			"stays where git still lists it",
			wasIn("/r/B-f", "/r/B", "/r/B-f", "/r/B-f/.worktrees/g"),
			"/r/C-f",
			listed("/r/B", "/r/C-f", "/r/B-f/.worktrees/g"),
			["/r/B", "/r/C-f", "/r/B-f/.worktrees/g"],
		],
		[
			"stays where git lists it since the repository has moved",
			wasIn("/old/f", "/old", "/old/f", "/old/f/.worktrees/g"),
			"/new/h",
			listed("/new", "/new/h", "/new/f/.worktrees/g"),
			["/new", "/new/h", "/new/f/.worktrees/g"],
		],
		[
			"stays when another one has a session where it would go",
			wasIn(
				"/r/B-f",
				"/r/B",
				"/r/B-f",
				"/r/C-f/.worktrees/g",
				"/r/B-f/.worktrees/g",
			),
			"/r/C-f",
			listed("/r/B", "/r/C-f", "/r/C-f/.worktrees/g"),
			["/r/B", "/r/C-f", "/r/C-f/.worktrees/g", "/r/B-f/.worktrees/g"],
		],
		[
			"stays when the worktree around it has not moved",
			wasIn("/r/B-f", "/r/B", "/r/B-f", "/r/B-f/.worktrees/g"),
			"/r/new",
			listed("/r/B", "/r/B-f", "/r/new"),
			["/r/B", "/r/B-f", "/r/B-f/.worktrees/g"],
		],
	])("a worktree inside the linked one it was saved at %s", expectIds);

	it.each<Move>([
		[
			"it was saved at the main one",
			wasIn("/repos/B", "/repos/B", "/repos/B-f"),
			"/repos/new",
			listed("/repos/C", "/repos/new"),
			["/repos/C", "/repos/B-f"],
		],
		[
			"it was saved at a link to a folder",
			wasIn("/link", "/repos/B", "/repos/B-f"),
			"/repos/new",
			listed("/repos/B", "/repos/new"),
			["/repos/B", "/repos/B-f"],
		],
		[
			"git still lists the saved one",
			wasIn("/repos/B-f", "/repos/B", "/repos/B-f"),
			"/repos/new",
			listed("/repos/B", "/repos/B-f", "/repos/new"),
			["/repos/B", "/repos/B-f"],
		],
		[
			"git lists the saved one where the repository is now",
			wasIn("/old/f", "/old", "/old/f"),
			"/new/g",
			listed("/new", "/new/f", "/new/g"),
			["/new", "/new/f"],
		],
		[
			"the opened one has a session of its own",
			wasIn("/repos/B-f", "/repos/B", "/repos/B-g", "/repos/B-f"),
			"/repos/B-g",
			listed("/repos/B", "/repos/B-g"),
			["/repos/B", "/repos/B-g", "/repos/B-f"],
		],
		[
			"the opened one had a session where the repository was",
			wasIn("/old/f", "/old", "/old/g", "/old/f"),
			"/new/g",
			listed("/new", "/new/g"),
			["/new", "/new/g", "/new/f"],
		],
	])("does not take the opened worktree for the saved one when %s", expectIds);

	it.each([
		["the main folder", "/repos/B", ["/repos/B", "/repos/B-f"]],
		["the moved one", "/repos/C-f", ["/repos/B", "/repos/C-f"]],
		["the moved one, not listed yet", "/repos/D-f", ["/repos/B", "/repos/D-f"]],
	])(
		"follows the linked worktree it was saved at to where a link leads: %s",
		(_, realPath, ids) => {
			const { snapshot } = relocateSnapshot(
				wasIn("/repos/B-f", "/repos/B", "/repos/B-f"),
				{ rootPath: "/link", realPath, repoId: null },
				listed("/repos/B", "/repos/C-f"),
				true,
			);

			expect(snapshot.repositoryPath).toBe("/link");
			expect(snapshot.worktreeSessions.map((each) => each.worktreeId)).toEqual(
				ids,
			);
		},
	);

	it.each<[string, WorkspaceSnapshot, string, ReturnType<typeof listed>]>([
		[
			"the same folder",
			wasIn("/repo", "/repo", "/repo/f"),
			"/repo",
			listed("/repo", "/repo/f"),
		],
		[
			"the main worktree after a linked one",
			wasIn("/repo/f", "/repo", "/repo/f"),
			"/repo",
			listed("/repo", "/repo/f"),
		],
		[
			"the main worktree after a linked one that is gone",
			wasIn("/repo/f", "/repo", "/repo/f"),
			"/repo",
			listed("/repo"),
		],
		[
			"a linked worktree after the main one",
			wasIn("/repo", "/repo", "/repo/f"),
			"/repo/f",
			listed("/repo", "/repo/f"),
		],
		[
			"the same folder through a link",
			wasIn("/repo", "/repo", "/repo/f"),
			"/link",
			listed("/repo", "/repo/f"),
		],
		[
			"the folder itself after a link to it",
			wasIn("/link", "/repo", "/repo/f"),
			"/repo",
			listed("/repo", "/repo/f"),
		],
	])("keeps every id when it is opened at %s", (_name, saved, path, trees) => {
		expect(open(saved, path, trees)).toEqual({
			snapshot: { ...saved, repositoryPath: path },
			movedIds: {},
		});
	});

	it.each<
		[string, string, string | null, string | null, boolean, isMoved: boolean]
	>([
		["the same repository", "/link", "x", "x", false, true],
		["another repository", "/link", "x", "y", true, false],
		["another repository, at a root of its own", "/old", "x", "y", true, false],
		["the same workspace, without its id", "/link", "x", null, true, true],
		["the same workspace, saved without an id", "/link", null, "x", true, true],
		["another workspace, without its id", "/link", "x", null, false, false],
		["the root that was its folder", "/old", null, "x", false, true],
	])(
		"has the right ids when the main worktree is elsewhere, opened at %s",
		(_name, root, wasRepoId, repoId, isSameWorkspace, isMoved) => {
			const saved = { ...wasIn(root, "/old", "/old/f"), repoId: wasRepoId };
			const trees = listed("/new", "/new/f");
			const { movedIds } = open(saved, root, trees, repoId, isSameWorkspace);
			expect(movedIds).toEqual(
				isMoved ? { "/old": "/new", "/old/f": "/new/f" } : {},
			);
		},
	);

	it("leaves a snapshot without a selected worktree without one", () => {
		const saved = makeMinimalSnapshot({ repositoryPath: "/old" });
		const { snapshot } = open(saved, "/new", listed("/new"));
		expect(snapshot.selectedWorktreeId).toBeNull();
	});
});

it("builds a saved workspace entry from repo-scoped runtime state", () => {
	const state = createWorkspaceState([
		{
			id: "main",
			repositoryId: "repo-1",
			branchName: "main",
			path: "/repo",
			label: "main",
			isMain: true,
		},
	]);

	const saved = buildSavedWorkspace("ws-a", "/repo", "repo-id-a", state);
	expect(saved.workspaceId).toBe("ws-a");
	expect(saved.snapshot.repositoryPath).toBe("/repo");
});

it("finds a saved workspace by repoId before falling back to path", () => {
	expect(
		findSavedWorkspaceMatch(
			{
				workspaceId: "ws-a",
				repositoryPath: "/repo-a",
				repoId: "repo-id-a",
				snapshot: {
					repositoryPath: "/repo-a",
					repoId: "repo-id-a",
					selectedWorktreeId: null,
					commandPresets: [],
					worktreeSessions: [],
				},
			},
			{ repoId: "repo-id-a", rootPath: "/different-path", name: "repo-a" },
		),
	).toBe(true);
});

it("treeExpandedPaths does not survive a snapshot round-trip", () => {
	// Build state with one worktree and set tree expanded paths
	let state = createWorkspaceState([
		{
			id: "main",
			repositoryId: "repo-1",
			branchName: "main",
			path: "/repo",
			label: "main",
			isMain: true,
		},
	]);
	state = workspaceReducer(state, {
		type: "session/setTreeExpandedPaths",
		worktreeId: "main",
		paths: ["", "src"],
	});
	expect(state.sessionsByWorktreeId["main"].treeExpandedPaths).toEqual([
		"",
		"src",
	]);

	// Serialize to snapshot
	const snapshot = buildWorkspaceSnapshot("/repo", null, state);

	// Restore snapshot into fresh state
	let restored = createWorkspaceState([
		{
			id: "main",
			repositoryId: "repo-1",
			branchName: "main",
			path: "/repo",
			label: "main",
			isMain: true,
		},
	]);
	restored = workspaceReducer(restored, {
		type: "session/restoreSnapshot",
		workspaceId: "ws-1",
		snapshot: snapshot.worktreeSessions[0],
	});

	// treeExpandedPaths must be reset to [] — it is never persisted
	expect(restored.sessionsByWorktreeId["main"].treeExpandedPaths).toEqual([]);
});

import { PersistedWorktreeSessionSchema } from "../../../shared/models/persisted-workspace-state";

describe("PersistedWorktreeSessionSchema title field", () => {
	it("defaults to empty string when missing", () => {
		const parsed = PersistedWorktreeSessionSchema.parse({
			worktreeId: "w1",
			note: "",
			reviewMode: "files",
			filesPaneMode: "files",
			viewerMode: "file",
			selectedFilePath: null,
			selectedChangedFilePath: null,
			activeProcessSessionId: null,
			nextAdHocNumber: 1,
			processSessions: [],
		});
		expect(parsed.title).toBe("");
	});

	it("round-trips a custom title", () => {
		const parsed = PersistedWorktreeSessionSchema.parse({
			worktreeId: "w1",
			note: "",
			reviewMode: "files",
			filesPaneMode: "files",
			viewerMode: "file",
			selectedFilePath: null,
			selectedChangedFilePath: null,
			activeProcessSessionId: null,
			nextAdHocNumber: 1,
			processSessions: [],
			title: "Payments refactor",
		});
		expect(parsed.title).toBe("Payments refactor");
	});

	it("silently strips reviewDrawerOpen from legacy per-session snapshots", () => {
		const oldSession = {
			worktreeId: "wt-1",
			title: "test",
			note: "",
			reviewMode: "files" as const,
			filesPaneMode: "files" as const,
			reviewDrawerOpen: true, // legacy field — must be stripped
			viewerMode: "file" as const,
			selectedFilePath: null,
			selectedChangedFilePath: null,
			selectedCommitSha: null,
			selectedCommitFilePath: null,
			activeProcessSessionId: null,
			reviewSidebarWidth: 280,
			nextAdHocNumber: 1,
			processSessions: [],
		};
		const parsed = PersistedWorktreeSessionSchema.parse(oldSession);
		expect("reviewDrawerOpen" in parsed).toBe(false);
		expect(parsed.worktreeId).toBe("wt-1");
		expect(parsed.reviewMode).toBe("files");
	});
});

describe("buildWorkspaceSnapshot title round-trip", () => {
	const worktrees = [
		{
			id: "main",
			repositoryId: "repo-1",
			branchName: "main",
			path: "/repo",
			label: "main",
			isMain: true,
		},
	];

	it("persists and restores a custom title through the snapshot", () => {
		const initial = createWorkspaceState(worktrees);
		const withTitle = workspaceReducer(initial, {
			type: "session/setTitle",
			worktreeId: "main",
			title: "Launch prep",
		});
		const snapshot = buildWorkspaceSnapshot("/repo", "repo-1", withTitle);
		const persisted = snapshot.worktreeSessions.find(
			(s) => s.worktreeId === "main",
		);
		expect(persisted?.title).toBe("Launch prep");
	});
});

describe("reviewSidebarWidth persistence", () => {
	const worktrees = [
		{
			id: "main",
			repositoryId: "repo-1",
			branchName: "main",
			path: "/repo",
			label: "main",
			isMain: true,
		},
	];

	it("round-trips reviewSidebarWidth through the snapshot", () => {
		let state = createWorkspaceState(worktrees);
		state = workspaceReducer(state, {
			type: "session/setReviewSidebarWidth",
			worktreeId: "main",
			width: 360,
		});

		const snapshot = buildWorkspaceSnapshot("/repo", null, state);
		expect(snapshot.worktreeSessions[0].reviewSidebarWidth).toBe(360);

		let restored = createWorkspaceState(worktrees);
		restored = workspaceReducer(restored, {
			type: "session/restoreSnapshot",
			workspaceId: "ws-1",
			snapshot: snapshot.worktreeSessions[0],
		});

		expect(restored.sessionsByWorktreeId["main"].reviewSidebarWidth).toBe(360);
	});

	it("PersistedWorktreeSessionSchema defaults reviewSidebarWidth to 280 when absent", () => {
		const parsed = PersistedWorktreeSessionSchema.parse({
			worktreeId: "main",
			note: "",
			reviewMode: "files",
			filesPaneMode: "files",
			viewerMode: "file",
			selectedFilePath: null,
			selectedChangedFilePath: null,
			activeProcessSessionId: null,
			nextAdHocNumber: 1,
			processSessions: [],
		});
		expect(parsed.reviewSidebarWidth).toBe(280);
	});
});

describe("buildWorkspaceSnapshot of sessions that are not opened yet", () => {
	const saveWith = (...pending: WorkspaceSnapshot["worktreeSessions"]) =>
		buildWorkspaceSnapshot(
			"/repos/b",
			null,
			createWorkspaceState(
				[
					{
						id: "/repos/b",
						repositoryId: "repo-1",
						branchName: "main",
						path: "/repos/b",
						label: "main",
						isMain: true,
					},
				],
				pending,
			),
		).worktreeSessions;

	it("appends sessions whose worktree is missing from the state", () => {
		const orphan = makeSession("/repos/b-deleted-worktree");
		expect(saveWith(orphan).map((s) => s.worktreeId)).toEqual([
			"/repos/b",
			"/repos/b-deleted-worktree",
		]);
	});

	it("replaces a present-but-empty session with the rich pending version", () => {
		// restoreSnapshot only ever materialises the SELECTED worktree into live
		// state; every OTHER worktree is present-but-empty there. A pending entry
		// means "the live copy is an unmaterialized placeholder" — the pending
		// version must win, replacing (not duplicating) the placeholder so its
		// rich data survives the write.
		const richPending = makeSession("/repos/b", "resume here");

		const saved = saveWith(richPending);

		expect(saved).toHaveLength(1);
		expect(saved[0]).toEqual(richPending);
	});
});

describe("viewer fields persistence", () => {
	it("round trip: viewer fields survive serialize, parse and restore", () => {
		const trees = ["a", "b"].map((id) => ({
			id,
			repositoryId: "repo-1",
			branchName: id,
			path: `/repo/${id}`,
			label: id,
			isMain: id === "a",
		}));
		let state = createWorkspaceState(trees);
		state = workspaceReducer(state, {
			type: "session/openViewer",
			worktreeId: "a",
		});
		state = workspaceReducer(state, {
			type: "session/setViewerFull",
			worktreeId: "a",
			full: true,
		});

		const snapshot = WorkspaceSnapshotSchema.parse(
			JSON.parse(JSON.stringify(buildWorkspaceSnapshot("/repo", null, state))),
		);
		const restored = workspaceReducer(createWorkspaceState(trees), {
			type: "workspace/restoreSnapshot",
			workspaceId: "ws-test",
			worktrees: trees,
			snapshot,
		});

		const pick = (id: string) => {
			const s = restored.sessionsByWorktreeId[id];
			return [s.viewerOpen, s.viewerFull];
		};
		expect(pick("a")).toEqual([true, true]);
		expect(pick("b")).toEqual([false, false]);
	});
});
