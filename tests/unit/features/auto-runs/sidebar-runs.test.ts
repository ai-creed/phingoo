import { describe, expect, it } from "vitest";
import {
	applyAutoRuns,
	describeAutoRunRows,
	runOfWorktree,
	sidebarRunsOf,
	worktreeHasTerminals,
} from "../../../../src/features/auto-runs/logic/sidebar-runs";
import type { SessionSidebarWorkspace } from "../../../../src/features/workspace/components/SessionSidebar";
import type { AutoRun } from "../../../../shared/models/auto-run";
import type { AutoRunRow } from "../../../../shared/contracts/auto-runs";
import { makeRow } from "../../plugins/helpers/make-auto-run-json";

function rowAt(
	run: Partial<AutoRun>,
	worktreeId: string | null = "wt-1",
	workspaceId = "ws-1",
): AutoRunRow {
	return makeRow({
		run,
		workspace: { workspaceId, name: "ai-cortex", worktreeId },
	});
}

function workspace(
	over: Partial<SessionSidebarWorkspace> = {},
): SessionSidebarWorkspace {
	return {
		workspaceId: "ws-1",
		name: "ai-cortex",
		worktrees: [],
		selectedWorktreeId: null,
		attentionByWorktreeId: { "wt-1": "idle", "wt-2": "idle" },
		collapsedSummary: { sessionCount: 2, attentionTier: null },
		active: true,
		hydrated: true,
		...over,
	};
}

describe("runOfWorktree", () => {
	it("a live run wins its worktree, then the newest", () => {
		const doneNewer = rowAt({
			id: "done-newer",
			state: "done",
			createdAt: "2026-12-11T00:00:00.000Z",
		});
		const doneOlder = rowAt({
			id: "done-older",
			state: "done",
			// Later than the newer one when read as a string, earlier as a time.
			createdAt: "2026-12-11T01:00:00.000+02:00",
		});
		const runningOlder = rowAt({
			id: "running-older",
			createdAt: "2026-12-09T00:00:00.000Z",
		});
		const pick = (rows: AutoRunRow[]) =>
			runOfWorktree(rows, "ws-1", "wt-1")?.run.id;

		expect(pick([doneNewer, runningOlder])).toBe("running-older");
		expect(pick([runningOlder, doneNewer])).toBe("running-older");
		expect(pick([doneOlder, doneNewer])).toBe("done-newer");
		expect(pick([doneNewer, doneOlder])).toBe("done-newer");
	});

	it("matches the workspace and the worktree, and nothing else", () => {
		const rows = [
			rowAt({}, "wt-2"),
			rowAt({}, "wt-1", "ws-2"),
			rowAt({}, null),
		];
		expect(runOfWorktree(rows, "ws-1", "wt-1")).toBeNull();
		expect(runOfWorktree([makeRow({ workspace: null })], "ws-1", "wt-1")).toBe(
			null,
		);
	});
});

describe("applyAutoRuns", () => {
	it("applyAutoRuns returns the same objects for unmarked worktrees", () => {
		const processes = { rows: [], overflowCount: 0 };
		const workflowRow = { worktreeId: "wt-2" } as NonNullable<
			SessionSidebarWorkspace["workflowRowByWorktreeId"]
		>[string];
		const own = workspace({
			attentionByWorktreeId: { "wt-1": "idle", "wt-2": "activity" },
			attentionContextByWorktreeId: { "wt-2": "active: running tsc" },
			processesByWorktreeId: { "wt-2": processes },
			workflowRowByWorktreeId: { "wt-2": workflowRow },
		});
		const other = workspace({ workspaceId: "ws-2" });
		const workspaces = [own, other];

		expect(applyAutoRuns(workspaces, [])).toBe(workspaces);

		const [marked, untouched] = applyAutoRuns(workspaces, [
			rowAt({ state: "halted" }),
		]);
		expect(untouched).toBe(other);
		expect(marked.attentionByWorktreeId["wt-2"]).toBe("activity");
		expect(marked.attentionContextByWorktreeId?.["wt-2"]).toBe(
			"active: running tsc",
		);
		expect(marked.processesByWorktreeId?.["wt-2"]).toBe(processes);
		expect(marked.workflowRowByWorktreeId?.["wt-2"]).toBe(workflowRow);
		expect(marked.autoRunByWorktreeId?.["wt-2"]).toBeUndefined();
	});

	it.each([
		["starting", false, null],
		["running", false, null],
		["running", true, null],
		["running", null, null],
		["limit_wait", false, null],
		["parked", false, "actionRequired"],
		["halted", false, "actionRequired"],
		["stalled", false, "actionRequired"],
		["pair_lost", false, "actionRequired"],
		["setup_failed", false, "actionRequired"],
		["done", false, "ready"],
		["canceled", false, null],
		["some_new_state", false, "actionRequired"],
	] as const)(
		"row and workspace tiers per state: %s, quiet %s",
		(state, quiet, tier) => {
			const processes = { rows: [], overflowCount: 0 };
			const [marked] = applyAutoRuns(
				[
					workspace({
						attentionByWorktreeId: { "wt-1": "actionRequired" },
						attentionContextByWorktreeId: { "wt-1": "waiting: answer" },
						processesByWorktreeId: { "wt-1": processes },
						workflowRowByWorktreeId: {
							"wt-1": { worktreeId: "wt-1" } as NonNullable<
								SessionSidebarWorkspace["workflowRowByWorktreeId"]
							>[string],
						},
						collapsedSummary: {
							sessionCount: 1,
							attentionTier: "actionRequired",
						},
					}),
				],
				[rowAt({ state, quiet })],
			);
			expect(marked.attentionByWorktreeId["wt-1"]).toBe(tier ?? "idle");
			expect(marked.collapsedSummary).toEqual({
				sessionCount: 1,
				attentionTier: tier,
			});
			expect(marked.runTier).toBe(tier);
			expect(marked.attentionContextByWorktreeId).toEqual({});
			expect(marked.workflowRowByWorktreeId).toEqual({});
			expect(marked.processesByWorktreeId?.["wt-1"]).toBe(processes);
		},
	);

	it("a halted run still signals after five minutes", () => {
		const rows = [rowAt({ state: "halted" })];
		const workspaces = [workspace()];
		const first = applyAutoRuns(workspaces, rows);
		const now = Date.now();
		const clock = Date.now;
		Date.now = () => now + 5 * 60_000;
		try {
			const later = applyAutoRuns(workspaces, rows);
			expect(later[0].attentionByWorktreeId["wt-1"]).toBe("actionRequired");
			expect(later).toEqual(first);
		} finally {
			Date.now = clock;
		}
	});

	it("the collapsed dot keeps a higher tier from an unmarked worktree", () => {
		const [marked] = applyAutoRuns(
			[
				workspace({
					attentionByWorktreeId: { "wt-1": "idle", "wt-2": "actionRequired" },
				}),
			],
			[rowAt({ state: "done" })],
		);
		expect(marked.collapsedSummary.attentionTier).toBe("actionRequired");
		expect(marked.runTier).toBe("ready");
	});

	it("a workspace that is not loaded signals from the run list", () => {
		const dormant = workspace({
			hydrated: false,
			active: false,
			attentionByWorktreeId: {},
			collapsedSummary: { sessionCount: 0, attentionTier: null },
		});
		for (const worktreeId of ["wt-9", null]) {
			const [marked] = applyAutoRuns(
				[dormant],
				[rowAt({ state: "halted" }, worktreeId)],
			);
			expect(marked.runTier).toBe("actionRequired");
			expect(marked.collapsedSummary.attentionTier).toBe("actionRequired");
		}
	});

	it.each([
		["done", "ready"],
		["setup_failed", "actionRequired"],
	] as const)(
		"the header signals a %s run whose worktree's row shows another run",
		(state, tier) => {
			const running = rowAt({ id: "running" });
			const [marked] = applyAutoRuns(
				[workspace()],
				[rowAt({ id: "ended", state }), running],
			);
			expect(marked.runTier).toBe(tier);
			expect(marked.collapsedSummary.attentionTier).toBe(tier);
			expect(marked.autoRunByWorktreeId?.["wt-1"]).toBe(running);
			expect(marked.attentionByWorktreeId["wt-1"]).toBe("idle");
		},
	);
});

describe("sidebarRunsOf", () => {
	const runs = [rowAt({})];

	it("takes the runs of a ready state and the kept ones of a failed read", () => {
		expect(
			sidebarRunsOf({ kind: "ready", runs, readAt: 1, shownRoot: null }),
		).toBe(runs);
		expect(
			sidebarRunsOf({
				kind: "error",
				message: "no",
				failedAt: 1,
				sidebarRuns: runs,
			}),
		).toBe(runs);
	});

	it("too-old and plugin states mark nothing", () => {
		expect(sidebarRunsOf({ kind: "too-old", version: "0.24.0" })).toEqual([]);
		expect(
			sidebarRunsOf({
				kind: "plugin",
				status: { kind: "disabled" } as never,
			}),
		).toEqual([]);
		expect(sidebarRunsOf({ kind: "loading" })).toEqual([]);
	});
});

describe("describeAutoRunRows", () => {
	it("replaces the displayed attention of marked rows with what they show", () => {
		const unmarked = {
			worktreeId: "wt-2",
			processId: "p2",
			provider: null,
			state: "active",
			source: "process",
		};
		const snapshot = {
			"wt-1": {
				worktreeId: "wt-1",
				processId: "p1",
				provider: null,
				state: "actionRequired",
				source: "session",
				summary: "workflow halted",
			},
			"wt-2": unmarked,
		};

		describeAutoRunRows(
			snapshot,
			applyAutoRuns(
				[workspace()],
				[rowAt({ state: "halted" }), rowAt({}, "wt-unloaded")],
			),
		);

		expect(snapshot).toEqual({
			"wt-1": {
				worktreeId: "wt-1",
				processId: null,
				provider: null,
				state: "actionRequired",
				source: "auto-run",
				summary: "halted",
			},
			"wt-2": unmarked,
		});
	});
});

describe("worktreeHasTerminals", () => {
	const session = (tabs: string[], shells: string[]) => ({
		processSessionIds: tabs,
		floatingShellIds: shells,
	});

	it.each([
		["no terminals", session([], []), undefined, false],
		["an exited tab", session(["exited"], []), undefined, true],
		["a floating shell only", session([], ["shell"]), undefined, true],
		["no session", undefined, undefined, false],
		["a saved process", undefined, { processSessions: [{}] }, true],
	])("worktreeHasTerminals: %s", (_name, has, pending, expected) => {
		expect(worktreeHasTerminals(has, pending)).toBe(expected);
	});
});
