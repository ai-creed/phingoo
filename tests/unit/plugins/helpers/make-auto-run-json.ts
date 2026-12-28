// Shared with the Playwright specs: nothing here may depend on vitest.
import type { z } from "zod";
import type { AutoRunRow } from "../../../../shared/contracts/auto-runs.js";
import type {
	AutoRun,
	AutoRunEntry,
	AutoRunListSchema,
	AutoRunShow,
	AutoRunTurnPageSchema,
} from "../../../../shared/models/auto-run.js";

const RUN_ID = "ar_20261209170705_e2aee85c";
const TURN_ID = "t-1";

const ENDED_STATES = ["done", "canceled", "setup_failed"];

export function makeRun(over: Partial<AutoRun> = {}): AutoRun {
	// whisper prints these as null for a run that has ended.
	const ended: Partial<AutoRun> = ENDED_STATES.includes(over.state ?? "")
		? {
				lastEntryAt: null,
				turn: null,
				quiet: null,
				progress: null,
				supervisor: null,
			}
		: {};
	return {
		id: RUN_ID,
		name: "project-alias",
		type: "spec-driven-development",
		state: "running",
		phase: "plan-execution",
		round: 1,
		reason: null,
		repoRoot: "/Users/me/Dev/ai-cortex",
		worktree: "/Users/me/Dev/ai-cortex/.worktrees/project-alias",
		branch: "feat/project-alias",
		baseCommit: "36ce5450000000000000000000000000000000aa",
		createdAt: "2026-12-09T17:07:05.000Z",
		restarts: 0,
		judgementResumes: 0,
		operatorResumes: 0,
		maxJudgementResumes: 2,
		lastEntryAt: "2026-12-09T19:41:12.000Z",
		turn: {
			agent: "claude",
			role: "implementer",
			round: 1,
			since: "2026-12-09T18:30:00.000Z",
		},
		quiet: false,
		progress: { done: 60, total: 66, current: "61" },
		supervisor: { origin: "phingoo:term-1", since: "2026-12-09T19:12:00.000Z" },
		startedBy: { origin: "phingoo:term-1" },
		worktreePresent: true,
		stateSince: "2026-12-09T17:07:05.000Z",
		...ended,
		...over,
	};
}

export function makeRow(
	over: { run?: Partial<AutoRun> } & Partial<Omit<AutoRunRow, "run">> = {},
): AutoRunRow {
	const { run: runOver, ...rest } = over;
	const {
		repoRoot: _repoRoot,
		worktree: _worktree,
		baseCommit: _baseCommit,
		...facts
	} = makeRun(runOver);
	const sessionName = "ai-cortex · claude";
	const supervisorName = facts.supervisor ? sessionName : null;
	const startedByName = facts.startedBy ? sessionName : null;
	let jump: AutoRunRow["jump"] = { step: 3, label: "go to ai-cortex" };
	if (supervisorName) {
		jump = { step: 1, label: `go to ${supervisorName}` };
	} else if (startedByName) {
		jump = { step: 2, label: `go to ${startedByName} (started it)` };
	}
	return {
		run: facts,
		repoName: "ai-cortex",
		workspace: {
			workspaceId: "ws-1",
			name: "ai-cortex",
			worktreeId: "wt-1",
		},
		supervisorName,
		startedByName,
		jump,
		...rest,
	};
}

export function makeList(runs: AutoRun[]): z.infer<typeof AutoRunListSchema> {
	return { schemaVersion: 1, filter: { live: true, since: "all" }, runs };
}

export function makeShow(
	run: AutoRun,
	over: Partial<AutoRunShow> = {},
): AutoRunShow {
	const agent = (
		name: string,
		role: string,
	): AutoRunShow["agents"][number] => ({
		agent: name,
		role,
		alive: true,
		exitedAt: null,
		lastEntryAt: run.lastEntryAt,
		lastOutputAt: run.lastEntryAt,
		lastMessages: [],
		sessionLog: `/Users/me/.ai-whisper/auto-runs/${run.id}/mount-${name}.log`,
		screen: { cols: 120, rows: 40 },
	});
	return {
		schemaVersion: 1,
		run,
		agents: [agent("claude", "implementer"), agent("codex", "reviewer")],
		phases: [
			{
				name: run.phase,
				startedAt: run.createdAt,
				endedAt: null,
				outcome: null,
				turns: run.turn
					? [
							{
								id: TURN_ID,
								agent: run.turn.agent,
								role: run.turn.role,
								round: run.turn.round,
								startedAt: run.turn.since,
								endedAt: null,
								entryCount: 1,
								summary: null,
							},
						]
					: [],
			},
		],
		history: [],
		...over,
	};
}

export function makeTurnPage(
	turnId: string,
	entries: AutoRunEntry[],
	nextCursor: string | null = null,
): z.infer<typeof AutoRunTurnPageSchema> {
	return { schemaVersion: 1, turnId, entries, nextCursor };
}
