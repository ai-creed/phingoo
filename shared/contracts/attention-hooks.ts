import { z } from "zod";

// Settings → Attention → "Agent hooks": the opt-in installer for the
// zero-token attention hooks (spec
// docs/superpowers/specs/2026-12-25-attention-hooks-and-plugins.md §2).
//
// The renderer names a CLI by id and an action; it never sends a path. Main
// knows where each CLI keeps its configuration (AGENTS.md IPC trust boundary).

export const ATTENTION_HOOKS_STATUS_CHANNEL = "attentionHooks:status";
export const ATTENTION_HOOKS_PREVIEW_CHANNEL = "attentionHooks:preview";
export const ATTENTION_HOOKS_APPLY_CHANNEL = "attentionHooks:apply";

// Mirrors HookTargetId (services/attention/hook-installer/types.ts); a
// compile-time check in electron/main/attention-ipc.ts keeps them in sync.
export const AttentionHookTargetSchema = z.enum([
	"claude",
	"codex",
	"gemini",
	"qwen",
]);
export type AttentionHookTarget = z.infer<typeof AttentionHookTargetSchema>;

export const AttentionHookActionSchema = z.enum(["install", "uninstall"]);
export type AttentionHookAction = z.infer<typeof AttentionHookActionSchema>;

export const AttentionHookRequestSchema = z.object({
	target: AttentionHookTargetSchema,
	action: AttentionHookActionSchema,
});
export type AttentionHookRequest = z.infer<typeof AttentionHookRequestSchema>;

/**
 * - `installed`: our hooks are in this CLI's configuration.
 * - `not-installed`: the CLI is set up on this machine, without our hooks.
 * - `cannot-parse`: its configuration could not be read safely (comments,
 *   invalid syntax); installing would leave it untouched and say why.
 */
export type AttentionHookState = "installed" | "not-installed" | "cannot-parse";

/** One row per agent CLI that is set up on this machine. */
export type AttentionHookCliStatus = {
	target: AttentionHookTarget;
	label: string;
	state: AttentionHookState;
	/** Our hooks are present in at least one of the CLI's files. */
	installed: boolean;
	/** Installed, but installing again would change something (newer events). */
	updateAvailable: boolean;
	/** Why the state is `cannot-parse`; null otherwise. */
	problem: string | null;
};

/** What an install / removal would do (dry run) or did. */
export type AttentionHookResult = {
	target: AttentionHookTarget;
	action: AttentionHookAction;
	/** True for a preview: nothing was written. */
	dryRun: boolean;
	outcome: "changed" | "unchanged" | "skipped" | "error";
	/** Human-readable report: files, line diff (previews), backups, notes. */
	report: string;
	/** The CLI's status after the call. */
	status: AttentionHookCliStatus | null;
};
