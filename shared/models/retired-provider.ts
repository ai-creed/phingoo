import {
	AGENT_PROVIDER_IDS,
	type AgentProviderId,
} from "./agent-provider.js";
import type { UsageProvider } from "./usage.js";

// An agent that no longer exists. Its stored usage stays readable and is
// reported under "other".
export const RETIRED_PROVIDER_ID = "ezio";
export const RETIRED_RECORD_ROOT = "/.local/state/ezio/sessions/";
export const RETIRED_HAX_ROOT = "/.local/state/hax/sessions/";

// Test the retired id first: it may still be in the registry.
export function toUsageProvider(raw: string): UsageProvider {
	if (raw === RETIRED_PROVIDER_ID) return "other";
	return (AGENT_PROVIDER_IDS as readonly string[]).includes(raw)
		? (raw as AgentProviderId)
		: "other";
}

export function isRetiredHaxPath(path: string): boolean {
	return path.replaceAll("\\", "/").includes(RETIRED_HAX_ROOT);
}
