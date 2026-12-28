import { describe, expect, it } from "vitest";
import {
	AutoRunListSchema,
	AutoRunSchema,
	AutoRunShowSchema,
	AutoRunTurnPageSchema,
} from "../../../shared/models/auto-run.js";
import {
	makeList,
	makeRow,
	makeRun,
	makeShow,
	makeTurnPage,
} from "../plugins/helpers/make-auto-run-json.js";

const listExample = {
	schemaVersion: 1,
	filter: { live: false, since: "all" },
	runs: [
		{
			id: "ar_20261209170705_e2aee85c",
			name: "project-alias",
			type: "spec-driven-development",
			state: "running",
			phase: "plan-execution",
			round: 1,
			reason: null,
			repoRoot: "/Users/me/Dev/ai-cortex",
			worktree: "/Users/me/Dev/ai-cortex/.worktrees/project-alias",
			branch: "feat/project-alias",
			baseCommit: "36ce545",
			createdAt: "2026-12-09T17:07:05.000Z",
			restarts: 0,
			judgementResumes: 0,
			operatorResumes: 1,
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
			supervisor: { origin: "my-session", since: "2026-12-09T19:12:00.000Z" },
			startedBy: { origin: "my-session" },
			worktreePresent: true,
			stateSince: "2026-12-09T19:10:00.000Z",
		},
	],
};

const showExample = {
	schemaVersion: 1,
	run: listExample.runs[0],
	agents: [
		{
			agent: "claude",
			role: "implementer",
			alive: true,
			exitedAt: null,
			lastEntryAt: "2026-12-09T19:41:12.000Z",
			lastOutputAt: "2026-12-09T19:41:40.000Z",
			lastMessages: [
				{ at: "2026-12-09T19:40:50.000Z", text: "Task 60 is approved" },
			],
			sessionLog:
				"/Users/me/.ai-whisper/auto-runs/ar_20261209170705_e2aee85c/mount-claude.log",
			screen: { cols: 120, rows: 40 },
		},
	],
	phases: [
		{
			name: "plan-execution",
			startedAt: "2026-12-09T17:43:46.238Z",
			endedAt: null,
			outcome: null,
			turns: [
				{
					id: "t-41",
					agent: "claude",
					role: "implementer",
					round: 1,
					startedAt: "2026-12-09T18:30:00.000Z",
					endedAt: null,
					entryCount: 1424,
					summary: "Task 60 is approved",
				},
			],
		},
	],
	history: [
		{ kind: "halt", at: "2026-12-09T18:00:00.000Z", reason: "escalated" },
		{
			kind: "judgement_resume",
			at: "2026-12-09T18:05:00.000Z",
			reason: "the reviewer is wrong",
			message: "carry on",
			number: 1,
			origin: null,
		},
	],
};

const turnExample = {
	schemaVersion: 1,
	turnId: "t-41",
	entries: [
		{
			at: "2026-12-09T19:40:50.000Z",
			actor: "claude",
			kind: "message",
			text: "Task 60 is approved",
		},
	],
	nextCursor: null,
};

describe("auto-run schemas", () => {
	it("parses the contract's own list, show and turn examples", () => {
		expect(AutoRunListSchema.parse(listExample)).toEqual(listExample);
		expect(AutoRunShowSchema.parse(showExample)).toEqual(showExample);
		expect(AutoRunTurnPageSchema.parse(turnExample)).toEqual(turnExample);
	});

	it("accepts null in every field the contract marks as nullable", () => {
		const run = {
			...listExample.runs[0],
			phase: null,
			round: null,
			reason: null,
			lastEntryAt: null,
			turn: null,
			quiet: null,
			progress: null,
			supervisor: null,
			startedBy: null,
			stateSince: null,
		};
		expect(AutoRunSchema.parse(run)).toEqual(run);
		const nested = {
			...listExample.runs[0],
			turn: { ...listExample.runs[0].turn, round: null },
			progress: { done: 1, total: 2, current: null },
			supervisor: { origin: null, since: "2026-12-09T19:12:00.000Z" },
			startedBy: { origin: null },
		};
		expect(AutoRunSchema.parse(nested)).toEqual(nested);
		const show = makeShow(makeRun(), {
			agents: [
				{
					...showExample.agents[0],
					exitedAt: null,
					lastEntryAt: null,
					lastOutputAt: null,
					sessionLog: null,
				},
			],
			phases: [
				{
					name: null,
					startedAt: null,
					endedAt: null,
					outcome: null,
					turns: [
						{
							id: "t-1",
							agent: "ai-whisper",
							role: null,
							round: null,
							startedAt: "2026-12-09T18:30:00.000Z",
							endedAt: null,
							entryCount: 1,
							summary: null,
						},
					],
				},
			],
			history: [
				{
					kind: "operator_resume",
					at: "2026-12-09T18:00:00.000Z",
					message: null,
					origin: null,
				},
				{ kind: "halt", at: "2026-12-09T17:00:00.000Z", reason: null },
			],
		});
		expect(AutoRunShowSchema.parse(show)).toEqual(show);
	});

	it.each([
		"id",
		"name",
		"type",
		"state",
		"repoRoot",
		"worktree",
		"branch",
		"baseCommit",
		"createdAt",
		"restarts",
		"judgementResumes",
		"operatorResumes",
		"maxJudgementResumes",
		"worktreePresent",
	])("rejects a null %s", (field) => {
		expect(
			AutoRunSchema.safeParse({ ...makeRun(), [field]: null }).success,
		).toBe(false);
	});

	it("ignores unknown fields and accepts an unknown state and history kind", () => {
		const run = makeRun({ state: "hibernating", type: "new-workflow" });
		expect(AutoRunSchema.parse({ ...run, mood: "calm" })).toEqual(run);
		const show = makeShow(run, {
			history: [{ kind: "teleport", at: "2026-12-09T18:00:00.000Z" }],
		});
		expect(AutoRunShowSchema.parse({ ...show, extra: 1 })).toEqual(show);
	});

	it("rejects schemaVersion 2", () => {
		expect(
			AutoRunListSchema.safeParse({ ...makeList([]), schemaVersion: 2 })
				.success,
		).toBe(false);
		expect(
			AutoRunShowSchema.safeParse({
				...makeShow(makeRun()),
				schemaVersion: 2,
			}).success,
		).toBe(false);
		expect(
			AutoRunTurnPageSchema.safeParse({
				...makeTurnPage("t-1", []),
				schemaVersion: 2,
			}).success,
		).toBe(false);
	});

	it("rejects a list without a filter", () => {
		expect(
			AutoRunListSchema.safeParse({ schemaVersion: 1, runs: [] }).success,
		).toBe(false);
	});
});

describe("auto-run fixtures", () => {
	it("builds values the schemas accept without loss", () => {
		const list = makeList([makeRun()]);
		expect(AutoRunListSchema.parse(list)).toEqual(list);
		const show = makeShow(makeRun());
		expect(AutoRunShowSchema.parse(show)).toEqual(show);
		const page = makeTurnPage("t-1", turnExample.entries, "c1.2.t-1.ab");
		expect(AutoRunTurnPageSchema.parse(page)).toEqual(page);
	});

	it("leaves the paths out of a row and names only the sessions the run has", () => {
		const row = makeRow();
		expect(Object.keys(row.run)).not.toContain("repoRoot");
		expect(Object.keys(row.run)).not.toContain("worktree");
		expect(Object.keys(row.run)).not.toContain("baseCommit");
		expect(row.supervisorName).not.toBeNull();
		const unwatched = makeRow({ run: { supervisor: null, startedBy: null } });
		expect(unwatched.supervisorName).toBeNull();
		expect(unwatched.startedByName).toBeNull();
	});
});
