import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import { WorkspaceRegistryService } from "../../../services/workspace/workspace-registry-service";
import { WorktreeService } from "../../../services/worktrees/worktree-service";
import { backend, desktopClient } from "./fake-desktop";

export const git = (cwd: string, ...args: string[]) =>
	execFileSync(
		"git",
		["-c", "user.name=test", "-c", "user.email=test@example.com", ...args],
		{ cwd, stdio: ["ignore", "pipe", "ignore"], encoding: "utf8" },
	);

/** With `linked` as the paths of its linked worktrees. */
export function makeRepository(main: string, ...linked: string[]) {
	mkdirSync(main, { recursive: true });
	git(main, "init", "-q", "-b", "main");
	git(main, "commit", "-q", "--allow-empty", "-m", "first");
	for (const path of linked) git(main, "worktree", "add", "-q", path);
}

type Call = "openRepository" | "listWorktrees";

/**
 * Puts the app's own services behind the fake client: repositories are opened
 * and listed as the main process does it, in a folder that `clean` removes.
 */
export function useRealGit() {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "git-")));
	const service = new WorktreeService();
	let registry = new WorkspaceRegistryService();
	let failing: Call | null = null;
	const working = async <T>(work: () => Promise<T>, call?: Call) => {
		backend.working++;
		try {
			if (call && failing === call) {
				failing = null;
				throw new Error(`${call} failed once`);
			}
			return await work();
		} finally {
			backend.working--;
		}
	};
	vi.spyOn(desktopClient.workspace, "openRepository").mockImplementation(
		(path) =>
			working(async () => {
				const repository = await service.setRepositoryRoot(path);
				return registry.register({
					workspaceId: `workspace:${repository.repoId}`,
					repository,
				});
			}, "openRepository"),
	);
	vi.spyOn(desktopClient.repository, "listWorktrees").mockImplementation(
		(workspaceId) =>
			working(async () => {
				const listed = await service.listWorktrees(registry.get(workspaceId));
				backend.worktrees[workspaceId] = listed;
				return listed;
			}, "listWorktrees"),
	);
	vi.spyOn(desktopClient.repository, "createWorktree").mockImplementation(
		(workspaceId, name) =>
			working(() => service.createWorktree(registry.get(workspaceId), name)),
	);
	vi.spyOn(desktopClient.repository, "removeWorktree").mockImplementation(
		(workspaceId, worktreeId) =>
			working(() =>
				service.removeWorktree(registry.get(workspaceId), worktreeId),
			),
	);
	const listFakeIds = desktopClient.repository.listWorktreeIds;
	vi.spyOn(desktopClient.repository, "listWorktreeIds").mockImplementation(
		async (workspaceId) => {
			await listFakeIds(workspaceId);
			return working(() => service.listWorktreeIds(registry.get(workspaceId)));
		},
	);
	return {
		dir,
		service,
		get registry() {
			return registry;
		},
		/** The next call of this kind fails; with `null`, none does any more. */
		failOnce: (call: Call | null) => void (failing = call),
		/** The app is quit: no folder is open in the main process any more. */
		quit: () => {
			registry = new WorkspaceRegistryService();
			backend.running.clear();
		},
		/** The workspace that a folder opens after a start of the app. */
		workspaceAt: async (path: string) =>
			`workspace:${(await service.setRepositoryRoot(path)).repoId}`,
		clean: () => {
			vi.restoreAllMocks();
			rmSync(dir, { recursive: true, force: true });
		},
	};
}
