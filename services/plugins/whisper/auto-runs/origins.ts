import { basename } from "node:path";
import type {
	AutoRunFacts,
	AutoRunJump,
	AutoRunRow,
} from "../../../../shared/contracts/auto-runs.js";
import { phingooOrigin } from "../../../../shared/contracts/terminal-env.js";
import type { AgentProvider } from "../../../../shared/models/agent-attention.js";
import type { AutoRun } from "../../../../shared/models/auto-run.js";
import type { RunWorkspace } from "./run-workspaces.js";

const ORIGIN_PREFIX = phingooOrigin("");
const FOREIGN_ORIGIN_MAX = 40;

export type Origins = {
	name(origin: string | null): string;
	terminal(
		origin: string | null,
	): Extract<AutoRunJump, { kind: "terminal" }> | null;
};

export function createOrigins(facts: {
	liveTerminals: { id: string; workspaceId: string; worktreeId: string }[];
	agentOf: (terminalSessionId: string) => AgentProvider | null;
	closedTerminalWorkspace: (terminalSessionId: string) => string | null; // this run's exits, then persisted processSessions
	workspaceName: (workspaceId: string) => string | null;
}): Origins {
	const live = new Map(facts.liveTerminals.map((t) => [t.id, t]));
	const sessionId = (origin: string | null) =>
		origin?.startsWith(ORIGIN_PREFIX)
			? origin.slice(ORIGIN_PREFIX.length)
			: null;

	return {
		name(origin) {
			if (origin === null) return "another session";
			const id = sessionId(origin);
			if (id === null) return origin.slice(0, FOREIGN_ORIGIN_MAX);

			const terminal = live.get(id);
			const workspaceId =
				terminal?.workspaceId ?? facts.closedTerminalWorkspace(id);
			const workspace = workspaceId ? facts.workspaceName(workspaceId) : null;
			if (!terminal)
				return workspace ? `${workspace} (closed)` : "a closed terminal";

			const provider = facts.agentOf(id);
			const agent = provider && provider !== "other" ? provider : "terminal";
			return workspace ? `${workspace} · ${agent}` : agent;
		},
		terminal(origin) {
			const id = sessionId(origin);
			const terminal = id === null ? undefined : live.get(id);
			if (!terminal) return null;
			return {
				kind: "terminal",
				workspaceId: terminal.workspaceId,
				worktreeId: terminal.worktreeId,
				terminalSessionId: terminal.id,
			};
		},
	};
}

export function jumpFor(
	run: Pick<AutoRun, "supervisor" | "startedBy">,
	workspace: RunWorkspace | null,
	origins: Origins,
): { step: 1 | 2 | 3; label: string; target: AutoRunJump } | null {
	const supervisor = run.supervisor?.origin ?? null;
	const supervising = origins.terminal(supervisor);
	if (supervising) {
		return {
			step: 1,
			label: `go to ${origins.name(supervisor)}`,
			target: supervising,
		};
	}
	const starter = run.startedBy?.origin ?? null;
	const starting = origins.terminal(starter);
	if (starting) {
		return {
			step: 2,
			label: `go to ${origins.name(starter)} (started it)`,
			target: starting,
		};
	}
	if (!workspace) return null;
	return {
		step: 3,
		label: `go to ${workspace.name}`,
		target: { kind: "workspace", workspaceId: workspace.workspaceId },
	};
}

/** The run without its paths, which never leave the main process. */
export function factsOf(run: AutoRun): AutoRunFacts {
	const {
		repoRoot: _repoRoot,
		worktree: _worktree,
		baseCommit: _base,
		...facts
	} = run;
	return facts;
}

export function buildRow(
	run: AutoRun,
	workspace: RunWorkspace | null,
	origins: Origins,
): AutoRunRow {
	const jump = jumpFor(run, workspace, origins);
	return {
		run: factsOf(run),
		repoName: basename(run.repoRoot),
		workspace,
		supervisorName: run.supervisor ? origins.name(run.supervisor.origin) : null,
		startedByName: run.startedBy ? origins.name(run.startedBy.origin) : null,
		jump: jump && { step: jump.step, label: jump.label },
	};
}
