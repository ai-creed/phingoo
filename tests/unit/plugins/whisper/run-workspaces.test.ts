// @vitest-environment node
import { mkdir, mkdtemp, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
	listKnownWorkspaces,
	type KnownWorkspace,
} from "../../../../services/plugins/whisper/auto-runs/known-workspaces";
import { createRunWorkspaceMatcher } from "../../../../services/plugins/whisper/auto-runs/run-workspaces";
import type { PersistedSavedWorkspace } from "../../../../shared/models/persisted-workspace-state";
import type { Repository } from "../../../../shared/models/repository";
import type { Worktree } from "../../../../shared/models/worktree";

function repository(
	rootPath: string,
	over: Partial<Repository> = {},
): Repository {
	return {
		id: `repo-${basename(rootPath)}`,
		name: basename(rootPath),
		rootPath,
		repoId: null,
		...over,
	};
}

function known(workspaceId: string, rootPath: string): KnownWorkspace {
	return {
		workspaceId,
		name: basename(rootPath),
		repository: repository(rootPath),
	};
}

function saved(
	workspaceId: string,
	repositoryPath: string,
	repoId: string | null = null,
): PersistedSavedWorkspace {
	return {
		workspaceId,
		repositoryPath,
		repoId,
		snapshot: {
			repositoryPath,
			repoId,
			selectedWorktreeId: null,
			commandPresets: [],
			worktreeSessions: [],
		},
	};
}

function worktree(path: string): Worktree {
	return {
		id: path,
		repositoryId: "repo",
		branchName: basename(path),
		path,
		label: basename(path),
		isMain: false,
	};
}

function run(id: string, worktreePath: string, repoRoot: string) {
	return { id, worktree: worktreePath, repoRoot };
}

/** `paths` is read at each listing, so a test can add a worktree between calls. */
function matcher(
	workspaces: KnownWorkspace[],
	paths: Record<string, string[]>,
) {
	const listWorktrees = vi.fn(async (repo: Repository) =>
		(paths[repo.rootPath] ?? []).map(worktree),
	);
	const { match } = createRunWorkspaceMatcher({
		listWorkspaces: async () => [...workspaces],
		listWorktrees,
	});
	return { match, listWorktrees };
}

const A = known("workspace:a", "/dev/alpha");
const B = known("workspace:b", "/dev/beta");
const FEATURE = "/dev/alpha/.worktrees/feature";

describe("createRunWorkspaceMatcher", () => {
	it("matches worktree before repoRoot, through symbolic links", async () => {
		const base = await mkdtemp(join(tmpdir(), "rw-"));
		const real = join(base, "real");
		const link = join(base, "link");
		await mkdir(join(real, "a"), { recursive: true });
		await mkdir(join(real, "b", "wt"), { recursive: true });
		await symlink(real, link);
		const { match } = matcher(
			[known("workspace:a", join(link, "a")), known("workspace:b", real)],
			{
				[join(link, "a")]: [join(link, "a")],
				[real]: [join(link, "b", "wt")],
			},
		);

		const found = await match([
			run("r", join(real, "b", "wt"), join(real, "a")),
		]);

		expect(found.get("r")).toEqual({
			workspaceId: "workspace:b",
			name: "real",
			worktreeId: join(link, "b", "wt"),
		});
	});

	it("resolves a link in the run's own paths", async () => {
		const base = await mkdtemp(join(tmpdir(), "rw-"));
		const real = join(base, "real");
		const link = join(base, "link");
		await mkdir(join(real, "wt"), { recursive: true });
		await symlink(real, link);
		// git prints resolved paths, so the listing is under the real folder.
		const listed = join(real, "wt");
		const { match } = matcher([known("workspace:a", real)], {
			[real]: [listed],
		});

		const found = await match([
			run("wt", join(link, "wt"), "/elsewhere"),
			run("root", "/elsewhere", link),
		]);

		expect(found.get("wt")?.worktreeId).toBe(listed);
		expect(found.get("root")).toMatchObject({ workspaceId: "workspace:a" });
	});

	it("matches a repoRoot that is a linked worktree", async () => {
		const cortex = known("workspace:c", "/dev/ai-cortex");
		const linked = "/dev/ai-cortex/.worktrees/x";
		const { match } = matcher([cortex], {
			"/dev/ai-cortex": ["/dev/ai-cortex", linked],
		});

		const found = await match([run("r", "/gone", linked)]);

		expect(found.get("r")).toEqual({
			workspaceId: "workspace:c",
			name: "ai-cortex",
			worktreeId: null,
		});
	});

	it("takes the first workspace in listing order when two know a worktree", async () => {
		const { match } = matcher([A, B], {
			"/dev/alpha": [FEATURE],
			"/dev/beta": [FEATURE],
		});

		const found = await match([run("r", FEATURE, "/dev/beta")]);

		expect(found.get("r")?.workspaceId).toBe("workspace:a");
	});

	it("returns null for a run of no workspace", async () => {
		const { match } = matcher([A], { "/dev/alpha": ["/dev/alpha"] });

		const found = await match([run("r", "/other/wt", "/other")]);

		expect(found).toEqual(new Map([["r", null]]));
	});

	it("a workspace whose worktrees cannot be listed does not fail the others", async () => {
		const workspaces = [A, B];
		const { match, listWorktrees } = matcher(workspaces, {
			"/dev/alpha": [FEATURE],
			"/dev/beta": ["/dev/beta"],
		});
		const runs = [
			run("a", FEATURE, "/dev/alpha"),
			run("b", "/dev/beta", "/dev/beta"),
		];
		await match(runs);
		listWorktrees.mockImplementation(async (repo) => {
			if (repo.rootPath === "/dev/alpha") throw new Error("git failed");
			return [worktree("/dev/beta")];
		});
		workspaces.push(known("workspace:c", "/dev/gamma"));

		const found = await match(runs);

		expect(found.get("a")?.worktreeId).toBe(FEATURE);
		expect(found.get("b")?.worktreeId).toBe("/dev/beta");
	});

	it("a new run in a new worktree is matched on its first reading", async () => {
		const paths = { "/dev/alpha": [FEATURE] };
		const { match } = matcher([A], paths);
		const first = run("1", FEATURE, "/dev/alpha");
		await match([first]);
		const added = "/dev/alpha/.worktrees/next";
		paths["/dev/alpha"] = [FEATURE, added];

		const found = await match([first, run("2", added, "/dev/alpha")]);

		expect(found.get("1")?.worktreeId).toBe(FEATURE);
		expect(found.get("2")?.worktreeId).toBe(added);
	});

	it("a listing that failed is tried again for the same run", async () => {
		const { match, listWorktrees } = matcher([A], { "/dev/alpha": [FEATURE] });
		listWorktrees.mockRejectedValueOnce(new Error("git failed"));
		const runs = [run("r", FEATURE, "/dev/alpha")];

		expect((await match(runs)).get("r")).toEqual({
			workspaceId: "workspace:a",
			name: "alpha",
			worktreeId: null,
		});
		expect((await match(runs)).get("r")?.worktreeId).toBe(FEATURE);
	});

	it("a run listed before its worktree exists gets it at the next reading", async () => {
		const paths = { "/dev/alpha": ["/dev/alpha"] };
		const { match } = matcher([A], paths);
		const runs = [run("r", FEATURE, "/dev/alpha")];
		expect((await match(runs)).get("r")?.worktreeId).toBeNull();
		paths["/dev/alpha"] = ["/dev/alpha", FEATURE];

		expect((await match(runs)).get("r")?.worktreeId).toBe(FEATURE);
	});

	it("lists nothing again while every run has its worktree and the workspaces are the same", async () => {
		const paths = { "/dev/alpha": [FEATURE], "/dev/beta": ["/dev/beta"] };
		const { match, listWorktrees } = matcher([A, B], paths);
		const matched = [run("r", FEATURE, "/dev/alpha")];

		await match(matched);
		await match(matched);
		await match(matched);
		expect(listWorktrees).toHaveBeenCalledTimes(2);

		const missing = [
			...matched,
			run("x", "/gone/1", "/dev/alpha"),
			run("y", "/gone/2", "/nowhere"),
		];
		await match(missing);
		expect(listWorktrees).toHaveBeenCalledTimes(4);
		await match(missing);
		expect(listWorktrees).toHaveBeenCalledTimes(6);
	});

	it("an older call that finishes late does not replace a newer list", async () => {
		const { match, listWorktrees } = matcher([A], {});
		let finishOlder: (worktrees: Worktree[]) => void = () => {};
		listWorktrees
			.mockImplementationOnce(
				() => new Promise((resolve) => (finishOlder = resolve)),
			)
			.mockResolvedValueOnce([worktree(FEATURE)]);
		const runs = [run("r", FEATURE, "/dev/alpha")];
		const older = match(runs);
		await vi.waitFor(() => expect(listWorktrees).toHaveBeenCalledTimes(1));
		await match(runs);
		finishOlder([]);
		await older;

		expect((await match(runs)).get("r")?.worktreeId).toBe(FEATURE);
		expect(listWorktrees).toHaveBeenCalledTimes(2);
	});
});

describe("listKnownWorkspaces", () => {
	it("matches a workspace that was never opened in this session", async () => {
		const workspaces = listKnownWorkspaces(
			{ workspaces: [saved("workspace:d", "/dev/dormant", "d")] },
			[],
		);
		const { match } = matcher(workspaces, {
			"/dev/dormant": ["/dev/dormant"],
		});

		const found = await match([run("r", "/dev/dormant", "/dev/dormant")]);

		expect(found.get("r")).toEqual({
			workspaceId: "workspace:d",
			name: "dormant",
			worktreeId: "/dev/dormant",
		});
	});

	it("leaves out a workspace the operator removed", () => {
		const removed = repository("/dev/removed");

		const workspaces = listKnownWorkspaces({ workspaces: [] }, [
			{ workspaceId: "workspace:removed", repository: removed },
		]);

		expect(workspaces).toEqual([]);
	});

	it.each([
		["id", saved("workspace:open", "/old/path")],
		["repoId", saved("workspace:stale", "/old/path", "uuid")],
		["root path", saved("workspace:stale", "/dev/moved")],
	])(
		"uses the open workspace's id and name for the same repository, by %s",
		(_by, entry) => {
			const open = repository("/dev/moved", { name: "Moved", repoId: "uuid" });

			const workspaces = listKnownWorkspaces({ workspaces: [entry] }, [
				{ workspaceId: "workspace:open", repository: open },
			]);

			expect(workspaces).toEqual([
				{ workspaceId: "workspace:open", name: "Moved", repository: open },
			]);
		},
	);

	it("lists a repository once when two saved entries stand for it", () => {
		const open = repository("/dev/moved", { repoId: "uuid" });

		const workspaces = listKnownWorkspaces(
			{
				workspaces: [
					saved("workspace:open", "/dev/moved", "uuid"),
					saved("workspace:stale", "/old/path", "uuid"),
				],
			},
			[{ workspaceId: "workspace:open", repository: open }],
		);

		expect(workspaces.map((ws) => ws.workspaceId)).toEqual(["workspace:open"]);
	});
});
