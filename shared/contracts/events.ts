import { z } from "zod";

// --- Zod schemas ---

export const TerminalOutputEventSchema = z.object({
	sessionId: z.string(),
	data: z.string(),
});

export const TerminalExitEventSchema = z.object({
	sessionId: z.string(),
	exitCode: z.number().nullable(),
});

export const TerminalStateEventSchema = z.object({
	sessionId: z.string(),
	status: z.enum(["idle", "running", "exited", "error"]),
});

export const TerminalErrorEventSchema = z.object({
	sessionId: z.string(),
	message: z.string(),
});

export const TerminalWatchStateEventSchema = z.object({
	sessionId: z.string(),
	phoneOwned: z.boolean(),
	wasPhoneOwned: z.boolean(),
	cols: z.number().int().positive().nullable(),
	rows: z.number().int().positive().nullable(),
	provider: z.string().nullable(),
	label: z.string().nullable(),
	since: z.number(),
});

// --- Attention detector (main -> renderer) ---

export const ATTENTION_VERDICT_CHANNEL = "attention/verdict";
export const ATTENTION_FOCUS_SESSION_CHANNEL = "attention/focusSession";
export const ATTENTION_EXTERNAL_VERDICT_CHANNEL = "attention/externalVerdict";
// Renderer -> main, one-way (`ipcRenderer.send`).
export const ATTENTION_SYNC_CONTEXT_CHANNEL = "attention:syncContext";

// Mirrors AgentRunVerdict (shared/models/agent-run-state.ts).
export const AgentRunVerdictSchema = z.object({
	state: z.enum(["working", "waiting", "done", "failed", "unknown"]),
	since: z.number(),
	source: z.enum([
		"hook",
		"screen",
		"transcript",
		"terminal",
		"lifecycle",
		"none",
	]),
	rule: z.string(),
	detail: z.string().nullable(),
});

// One detector verdict change for a terminal session. `unknown` means the
// detector withdrew its opinion (switched off, session untracked).
export const AttentionVerdictEventSchema = z.object({
	terminalSessionId: z.string(),
	adapterId: z.string(),
	verdict: AgentRunVerdictSchema,
	// False while the agent has only ever sat at its first prompt.
	hadTurn: z.boolean(),
});

// The state of the agents running OUTSIDE the app's terminals (found through
// their hooks / transcripts) whose working directory lies inside one
// worktree of an open workspace — one event per worktree, carrying the
// session that most needs the user. `unknown` means no such agent is left.
// Ids only: main matched the directory to the worktree itself.
export const AttentionExternalVerdictEventSchema = z.object({
	workspaceId: z.string(),
	worktreeId: z.string(),
	adapterId: z.string(),
	// Display name of the agent CLI ("Claude Code").
	agentLabel: z.string(),
	verdict: AgentRunVerdictSchema,
	hadTurn: z.boolean(),
	// How many external agents currently run in this worktree.
	sessionCount: z.number().int().nonnegative(),
});

// A notification was clicked: select this session.
export const AttentionFocusSessionEventSchema = z.object({
	terminalSessionId: z.string(),
});

// What the renderer tells main so the detector knows which terminal sessions
// are agents and the notifier knows what the user is looking at. Ids only —
// main resolves everything else (AGENTS.md IPC trust boundary).
export const AttentionSyncContextSchema = z.object({
	workspaceId: z.string(),
	// True on the first publish after the renderer (re)mounted: main replays
	// the current verdicts of the listed agents.
	resync: z.boolean(),
	// Full snapshot of this workspace's running agent processes; sessions of
	// this workspace missing from it are untracked.
	agents: z.array(
		z.object({
			terminalSessionId: z.string(),
			worktreeId: z.string(),
			command: z.string().nullable(),
			label: z.string(),
			provider: z.string().nullable(),
		}),
	),
	visibleTerminalSessionIds: z.array(z.string()),
	// Worktrees (any workspace) where a whisper workflow currently runs.
	suppressedWorktreeIds: z.array(z.string()),
	// Display names for notification titles (branch names).
	worktreeLabels: z.record(z.string(), z.string()),
});

// --- Payload types ---

export type TerminalOutputEvent = z.infer<typeof TerminalOutputEventSchema>;
export type TerminalExitEvent = z.infer<typeof TerminalExitEventSchema>;
export type TerminalStateEvent = z.infer<typeof TerminalStateEventSchema>;
export type TerminalErrorEvent = z.infer<typeof TerminalErrorEventSchema>;
export type TerminalWatchStateEvent = z.infer<
	typeof TerminalWatchStateEventSchema
>;

export type AttentionVerdictEvent = z.infer<typeof AttentionVerdictEventSchema>;
export type AttentionExternalVerdictEvent = z.infer<
	typeof AttentionExternalVerdictEventSchema
>;
export type AttentionFocusSessionEvent = z.infer<
	typeof AttentionFocusSessionEventSchema
>;
export type AttentionSyncContext = z.infer<typeof AttentionSyncContextSchema>;

export {
	ShellEventRecordSchema,
	ShellReasonKindSchema,
	type ShellEventRecord,
	type ShellReasonKind,
} from "../models/shell-event-record.js";

export {
	REVIEW_COMMENT_CHANGED,
	ReviewCommentChangedEventSchema,
	type ReviewCommentChangedEvent,
} from "./review-comments.js";
