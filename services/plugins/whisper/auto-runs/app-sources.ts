import type { AutoRunRow } from "../../../../shared/contracts/auto-runs.js";
import type { AgentProvider } from "../../../../shared/models/agent-attention.js";
import type { AutoRun } from "../../../../shared/models/auto-run.js";
import type { PersistedWorkspaceStateV2 } from "../../../../shared/models/persisted-workspace-state.js";
import type { Repository } from "../../../../shared/models/repository.js";
import type { Worktree } from "../../../../shared/models/worktree.js";
import { listKnownWorkspaces } from "./known-workspaces.js";
import { buildRow, createOrigins, type Origins } from "./origins.js";
import { createRunWorkspaceMatcher } from "./run-workspaces.js";

type OpenWorkspace = { workspaceId: string; repository: Repository };

export function createAutoRunsSources(deps: {
	readState: () => Promise<PersistedWorkspaceStateV2>;
	openWorkspaces: () => OpenWorkspace[];
	listWorktrees: (repository: Repository) => Promise<Worktree[]>;
	terminals: {
		listSessions(): {
			id: string;
			workspaceId: string;
			worktreeId: string;
		}[];
		workspaceOf(sessionId: string): string | null;
	};
	agentOf: (terminalSessionId: string) => AgentProvider | null;
}): {
	origins(): Promise<Origins>;
	buildRows(runs: AutoRun[]): Promise<AutoRunRow[]>;
} {
	const matcher = createRunWorkspaceMatcher({
		listWorkspaces: async () =>
			listKnownWorkspaces(await deps.readState(), deps.openWorkspaces()),
		listWorktrees: deps.listWorktrees,
	});

	async function origins(): Promise<Origins> {
		// Names are worth keeping when the file can't be read: the open
		// workspaces still say what most terminals belong to.
		const state = await deps.readState().catch(() => null);
		const open = deps.openWorkspaces();
		const known = state
			? listKnownWorkspaces(state, open)
			: open.map(({ workspaceId, repository }) => ({
					workspaceId,
					name: repository.name,
				}));

		const savedWorkspaceOf = (terminalSessionId: string) => {
			const saved = state?.workspaces.find((workspace) =>
				workspace.snapshot.worktreeSessions.some((session) =>
					session.processSessions.some(
						(process) => process.terminalSessionId === terminalSessionId,
					),
				),
			);
			// An open workspace can have another id than the one it was saved under.
			return saved
				? listKnownWorkspaces({ workspaces: [saved] }, open)[0].workspaceId
				: null;
		};

		return createOrigins({
			liveTerminals: deps.terminals.listSessions(),
			agentOf: deps.agentOf,
			closedTerminalWorkspace: (id) =>
				deps.terminals.workspaceOf(id) ?? savedWorkspaceOf(id),
			workspaceName: (workspaceId) =>
				known.find((workspace) => workspace.workspaceId === workspaceId)
					?.name ?? null,
		});
	}

	return {
		origins,
		async buildRows(runs) {
			const [workspaces, names] = await Promise.all([
				matcher.match(runs),
				origins(),
			]);
			return runs.map((run) =>
				buildRow(run, workspaces.get(run.id) ?? null, names),
			);
		},
	};
}
