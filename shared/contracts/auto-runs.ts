import { z } from "zod";
import type { AutoRun, AutoRunEntry, AutoRunShow } from "../models/auto-run.js";
import type { PluginRuntimeStatus } from "../models/ecosystem-plugin.js";

// renderer → main (invoke)
export const AUTO_RUNS_GET_STATE = "autoRuns:getState";
export const AUTO_RUNS_REFRESH = "autoRuns:refresh";
export const AUTO_RUNS_SET_VIEW = "autoRuns:setView";
export const AUTO_RUNS_RETRY_RUN = "autoRuns:retryRun";
export const AUTO_RUNS_READ_TURN = "autoRuns:readTurn";
export const AUTO_RUNS_OPEN_RUN = "autoRuns:openRun";
export const AUTO_RUNS_JUMP = "autoRuns:jump";

// main → renderer (push)
export const AUTO_RUNS_ON_STATE = "autoRuns:onState";
export const AUTO_RUNS_ON_RUN_DETAIL = "autoRuns:onRunDetail";
export const AUTO_RUNS_ON_PEEK = "autoRuns:onPeek";
export const AUTO_RUNS_ON_JUMP = "autoRuns:onJump";

// These reach whisper's argv, so neither may start with a dash or hold a slash.
export const AutoRunIdSchema = z.string().regex(/^ar_\d{14}_[0-9a-f]+$/);
export const AutoRunTokenSchema = z.string().regex(/^\w[\w.:~+=@-]{0,199}$/); // turn id, cursor
export const AutoRunViewSchema = z.object({
	visible: z.boolean(),
	runId: AutoRunIdSchema.nullable(),
});
export const AutoRunTurnRequestSchema = z.object({
	runId: AutoRunIdSchema,
	turnId: AutoRunTokenSchema,
	before: AutoRunTokenSchema.nullable(),
});

export type AutoRunFacts = Omit<
	AutoRun,
	"repoRoot" | "worktree" | "baseCommit"
>;
export type AutoRunRow = {
	run: AutoRunFacts;
	repoName: string;
	workspace: {
		workspaceId: string;
		name: string;
		worktreeId: string | null;
	} | null; // worktreeId null: matched by repoRoot only
	supervisorName: string | null; // null exactly when run.supervisor is null
	startedByName: string | null; // null exactly when run.startedBy is null
	jump: { step: 1 | 2 | 3; label: string } | null;
};
export type AutoRunsState =
	| { kind: "loading" }
	| { kind: "plugin"; status: PluginRuntimeStatus }
	| { kind: "too-old"; version: string }
	| {
			kind: "error";
			message: string;
			failedAt: number;
			sidebarRuns: AutoRunRow[];
	  }
	| {
			kind: "ready";
			runs: AutoRunRow[];
			readAt: number;
			shownRoot: string | null;
	  };
export type AutoRunPeekStatus = "attached" | "no-log" | "unavailable" | "ended";
export type AutoRunAgentView = Omit<
	AutoRunShow["agents"][number],
	"sessionLog"
> & { peek: AutoRunPeekStatus };
export type AutoRunHistoryItem = {
	kind: string;
	at: string;
	reason: string | null;
	message: string | null;
	number: number | null;
	originName: string;
};
export type AutoRunDetail = {
	run: AutoRunFacts;
	agents: AutoRunAgentView[];
	phases: AutoRunShow["phases"];
	history: AutoRunHistoryItem[];
};
export type AutoRunDetailEvent =
	| { runId: string; ok: true; readAt: number; detail: AutoRunDetail }
	| { runId: string; ok: false; failedAt: number; message: string };
export type AutoRunPeekEvent =
	| {
			runId: string;
			agent: string;
			kind: "reset" | "append";
			bytes: Uint8Array;
			at: number;
	  }
	// unavailable: the log stopped being a file inside the root
	// closed: that session is over; bytes that follow are another one's
	| { runId: string; agent: string; kind: "unavailable" | "closed" };
export type AutoRunTurnResult =
	| { ok: true; entries: AutoRunEntry[]; nextCursor: string | null }
	| { ok: false; message: string };
export type AutoRunJump =
	| { kind: "terminal"; workspaceId: string; terminalSessionId: string }
	| { kind: "workspace"; workspaceId: string };
export type AutoRunJumpResult = { ok: true } | { ok: false; message: string };
export type InsightsShowView =
	| "memory"
	| { view: "runs"; runId: string | null };
export type AutoRunsApi = {
	getState(): Promise<AutoRunsState>;
	onState(cb: (state: AutoRunsState) => void): () => void;
	refresh(): Promise<void>;
	/** What this window shows. A non-null runId opens the run's detail and peeks; null closes them. */
	setView(view: { visible: boolean; runId: string | null }): Promise<void>;
	retryRun(runId: string): Promise<void>;
	onRunDetail(cb: (event: AutoRunDetailEvent) => void): () => void;
	onPeek(cb: (event: AutoRunPeekEvent) => void): () => void;
	readTurn(request: {
		runId: string;
		turnId: string;
		before: string | null;
	}): Promise<AutoRunTurnResult>;
	openRun(runId: string): Promise<{ target: "overlay" | "window" }>;
	/** Ok once the main window has been told where to go. It says itself what fails there. */
	jump(runId: string): Promise<AutoRunJumpResult>;
	onJump(cb: (target: AutoRunJump) => void): () => void;
};
