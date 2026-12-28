export type PhingooEnvName =
	| "DEBUG"
	| "GIT_PATH"
	| "USER_DATA_PATH"
	| "WORKSPACE_STATE_PATH"
	| "WHISPER_POLL_MS"
	| "WHISPER_STATE_ROOT"
	| "TERMINAL_BATCH_MS"
	| "PUSH_WAKE_ENDPOINT"
	| "FAKE_AGENT_CLIS"
	| "CORTEX_CACHE_ROOT"
	| "CODE_NAV_CACHE_ROOT"
	| "AGENT_ATTENTION_LOG"
	| "PTY_CAPTURE_DIR"
	| "ATTENTION_EVAL"
	| "ATTENTION_EVAL_DIR"
	| "ATTENTION_EVAL_MAX_MB";

/** Reads `PHINGOO_<name>`, falling back to the legacy `AI14ALL_<name>` only when the new one is undefined. */
export function readEnv(
	name: PhingooEnvName,
	env: NodeJS.ProcessEnv = process.env,
): string | undefined {
	return env[`PHINGOO_${name}`] ?? env[`AI14ALL_${name}`];
}
