import { AGENT_PROVIDER_IDS, type AgentProviderId } from "./agent-provider.js";
import type { UsageProvider } from "./usage.js";

// An agent that no longer exists. Its stored usage stays readable and is
// reported under "other".
export const RETIRED_PROVIDER_ID = "ezio";
export const RETIRED_RECORD_ROOT = "/.local/state/ezio/sessions/";
export const RETIRED_HAX_ROOT = "/.local/state/hax/sessions/";

export function toUsageProvider(raw: string): UsageProvider {
	return (AGENT_PROVIDER_IDS as readonly string[]).includes(raw)
		? (raw as AgentProviderId)
		: "other";
}

// The exact commands the app itself stored for the retired agent. Anything
// longer was typed by the user and is left alone.
export function isRetiredLaunchCommand(command: string): boolean {
	const trimmed = command.trim();
	return (
		trimmed === RETIRED_PROVIDER_ID ||
		trimmed === `whisper collab mount ${RETIRED_PROVIDER_ID}`
	);
}

export function isRetiredHaxPath(path: string): boolean {
	return path.replaceAll("\\", "/").includes(RETIRED_HAX_ROOT);
}
