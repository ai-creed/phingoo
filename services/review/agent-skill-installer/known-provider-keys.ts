import { ProviderIdSchema } from "../../../shared/contracts/agent-install.js";

/**
 * Saved files may still hold entries for providers that no longer exist.
 * Drop those keys before validating so the rest of the file stays usable.
 * Non-objects pass through unchanged and fail validation as before.
 */
export function keepKnownProviders(parsed: unknown): unknown {
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		return parsed;
	}
	const known: readonly string[] = ProviderIdSchema.options;
	return Object.fromEntries(
		Object.entries(parsed).filter(([key]) => known.includes(key)),
	);
}
