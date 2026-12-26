import { basename } from "node:path";
import type { PersistedWorkspaceStateV2 } from "../../../../shared/models/persisted-workspace-state.js";
import type { Repository } from "../../../../shared/models/repository.js";

export type KnownWorkspace = {
	workspaceId: string;
	name: string;
	repository: Repository;
};

/**
 * The saved state says which workspaces exist: it holds dormant ones and drops
 * removed ones, which the registry keeps until restart.
 */
export function listKnownWorkspaces(
	state: Pick<PersistedWorkspaceStateV2, "workspaces">,
	open: { workspaceId: string; repository: Repository }[],
): KnownWorkspace[] {
	const known = new Map<string, KnownWorkspace>();
	for (const saved of state.workspaces) {
		const live =
			open.find((entry) => entry.workspaceId === saved.workspaceId) ??
			open.find(
				(entry) =>
					saved.repoId !== null && entry.repository.repoId === saved.repoId,
			) ??
			open.find((entry) => entry.repository.rootPath === saved.repositoryPath);
		const workspaceId = live?.workspaceId ?? saved.workspaceId;
		if (known.has(workspaceId)) continue;
		const repository = live?.repository ?? {
			id: saved.workspaceId,
			name: basename(saved.repositoryPath),
			rootPath: saved.repositoryPath,
			repoId: saved.repoId,
		};
		known.set(workspaceId, {
			workspaceId,
			name: repository.name,
			repository,
		});
	}
	return [...known.values()];
}
