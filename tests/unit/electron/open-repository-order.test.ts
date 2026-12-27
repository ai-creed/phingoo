// @vitest-environment node
import { execFileSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	renameSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { Repository } from "../../../shared/models/repository.js";
import type { Worktree } from "../../../shared/models/worktree.js";

const handlers = vi.hoisted(
	() => new Map<string, (event: unknown, payload: unknown) => unknown>(),
);
vi.mock("electron", () => ({
	app: { getPath: () => "/tmp", getAppPath: () => "/tmp" },
	dialog: {},
	ipcMain: {
		handle: (channel: string, handler: () => unknown) =>
			handlers.set(channel, handler),
		on: () => {},
	},
	BrowserWindow: { getAllWindows: () => [] },
}));

import { registerIpcHandlers } from "../../../electron/main/ipc.js";
import { WorkspaceRegistryService } from "../../../services/workspace/workspace-registry-service.js";
import { WorktreeService } from "../../../services/worktrees/worktree-service.js";

const dir = realpathSync(mkdtempSync(join(tmpdir(), "order-")));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const git = (cwd: string, ...args: string[]) =>
	execFileSync(
		"git",
		["-c", "user.name=test", "-c", "user.email=test@example.com", ...args],
		{ cwd, stdio: "ignore" },
	);

// The window takes a listing that comes before the answer to an opening for one
// of the folder before (`readWorktrees` in use-workspace-lifecycle).
it("no listing of a new root is answered before the opening that sets it", async () => {
	const workspaceRegistry = new WorkspaceRegistryService();
	registerIpcHandlers({ webContents: {} } as never, {
		workspacePersistence: {} as never,
		settingsService: {} as never,
		workspaceRegistry,
		worktreeService: new WorktreeService(),
		review: { service: { onChange: () => () => {} } } as never,
		getCortexEnabled: () => false,
		resolveCortexBinary: async () => null,
	});
	const open = async (path: string) =>
		(await handlers.get("workspace:openRepository")!(null, { path })) as {
			workspaceId: string;
			repository: Repository;
		};
	const list = async (workspaceId: string) =>
		(await handlers.get("repository:listWorktrees")!(null, {
			workspaceId,
		})) as Worktree[];
	const main = join(dir, "repo");
	mkdirSync(main);
	git(main, "init", "-q");
	git(main, "commit", "-q", "--allow-empty", "-m", "first");
	const { workspaceId } = await open(main);
	const moved = join(dir, "moved");
	renameSync(main, moved);

	const answers: string[] = [];
	const listings: Promise<unknown>[] = [];
	const askForList = () =>
		listings.push(
			list(workspaceId).then(
				([{ path }]) => answers.push(`lists ${path}`),
				() => answers.push("cannot list"),
			),
		);
	askForList();
	// The first moment at which a listing finds the new root.
	workspaceRegistry.onChange(askForList);
	await open(moved).then(() => answers.push("opened"));
	await Promise.all(listings);

	expect(answers.slice(answers.indexOf("opened"))).toEqual([
		"opened",
		`lists ${moved}`,
	]);
	expect(answers).toContain("cannot list");
});
