import { realpath as fsRealpath } from "node:fs/promises";
import type { AutoRunRow } from "../../../../shared/contracts/auto-runs.js";
import type { AutoRun } from "../../../../shared/models/auto-run.js";
import type { Repository } from "../../../../shared/models/repository.js";
import type { Worktree } from "../../../../shared/models/worktree.js";
import type { KnownWorkspace } from "./known-workspaces.js";

export type RunWorkspace = NonNullable<AutoRunRow["workspace"]>;

type RunPaths = Pick<AutoRun, "id" | "worktree" | "repoRoot">;
type Listing = {
	workspace: KnownWorkspace;
	worktrees: Worktree[];
	failed: boolean;
};

const keyOf = ({ workspaceId, repository }: KnownWorkspace) =>
	`${workspaceId}\n${repository.rootPath}`;

export function createRunWorkspaceMatcher(deps: {
	listWorkspaces: () => Promise<KnownWorkspace[]>;
	listWorktrees: (repository: Repository) => Promise<Worktree[]>;
	realpath?: (path: string) => Promise<string>;
}): {
	match(runs: RunPaths[]): Promise<Map<string, RunWorkspace | null>>;
} {
	const realpath = deps.realpath ?? ((path: string) => fsRealpath(path));
	// Replaced whole and never changed in place: calls can overlap.
	let kept = new Map<string, Listing>();
	let listingsStarted = 0;
	let keptListing = 0;

	async function list(workspaces: KnownWorkspace[]): Promise<Listing[]> {
		const order = ++listingsStarted;
		const listings = await Promise.all(
			workspaces.map(async (workspace): Promise<Listing> => {
				try {
					const worktrees = await deps.listWorktrees(workspace.repository);
					return { workspace, worktrees, failed: false };
				} catch {
					const worktrees = kept.get(keyOf(workspace))?.worktrees ?? [];
					return { workspace, worktrees, failed: true };
				}
			}),
		);
		if (order > keptListing) {
			keptListing = order;
			kept = new Map(
				listings.map((listing) => [keyOf(listing.workspace), listing]),
			);
		}
		return listings;
	}

	async function matchAgainst(
		listings: Listing[],
		runs: RunPaths[],
	): Promise<Map<string, RunWorkspace | null>> {
		// Not kept between passes: a path that did not resolve may exist by now.
		const resolved = new Map<string, Promise<string>>();
		const resolve = (path: string) => {
			let real = resolved.get(path);
			if (!real) {
				real = realpath(path).catch(() => path);
				resolved.set(path, real);
			}
			return real;
		};

		const byWorktree = new Map<string, RunWorkspace>();
		const byRoot = new Map<string, RunWorkspace>();
		for (const { workspace, worktrees } of listings) {
			const { workspaceId, name, repository } = workspace;
			const [root, ...paths] = await Promise.all(
				[repository.rootPath, ...worktrees.map((wt) => wt.path)].map(resolve),
			);
			for (const [i, path] of paths.entries()) {
				if (!byWorktree.has(path))
					byWorktree.set(path, {
						workspaceId,
						name,
						worktreeId: worktrees[i].id,
					});
			}
			for (const path of [root, ...paths]) {
				if (!byRoot.has(path))
					byRoot.set(path, { workspaceId, name, worktreeId: null });
			}
		}

		return new Map(
			await Promise.all(
				runs.map(
					async (run) =>
						[
							run.id,
							byWorktree.get(await resolve(run.worktree)) ??
								byRoot.get(await resolve(run.repoRoot)) ??
								null,
						] as const,
				),
			),
		);
	}

	return {
		async match(runs) {
			const workspaces = await deps.listWorkspaces();
			const listings = workspaces.flatMap((workspace) => {
				const listing = kept.get(keyOf(workspace));
				// The name can change while the worktrees stay the same.
				return listing ? [{ ...listing, workspace }] : [];
			});
			const stale =
				listings.length !== workspaces.length ||
				kept.size !== workspaces.length ||
				listings.some((listing) => listing.failed);
			if (stale) return matchAgainst(await list(workspaces), runs);

			const matched = await matchAgainst(listings, runs);
			if (runs.every((run) => matched.get(run.id)?.worktreeId)) return matched;
			return matchAgainst(await list(workspaces), runs);
		},
	};
}
