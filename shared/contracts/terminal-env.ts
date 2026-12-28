/** Injected into every app-spawned PTY; agents echo it back in
 *  register_agent_session for pane-exact attribution (spec §5.1). */
export const TERMINAL_SESSION_ENV_VAR = "PHINGOO_TERMINAL_SESSION_ID";

/** Pre-rename name of the same variable, injected alongside the Phingoo one
 *  so older installed skills keep working. Removed in a later release (§9). */
export const LEGACY_TERMINAL_SESSION_ENV_VAR = "AI14ALL_TERMINAL_SESSION_ID";

/** ai-whisper records this as the origin of the runs a terminal starts and
 *  supervises, and hands it back unread. */
export const WHISPER_ORIGIN_ENV_VAR = "AI_WHISPER_ORIGIN";

export function phingooOrigin(terminalSessionId: string): string {
	return `phingoo:${terminalSessionId}`;
}
