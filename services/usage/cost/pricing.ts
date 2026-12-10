import type { UsageProvider } from "../../../shared/models/usage.js";

export interface ProviderRate {
	inputPerM: number;
	outputPerM: number;
	cacheReadPerM: number;
} // USD per 1M tokens, last verified 2026-06

// Blended per-provider median rate. This deliberately OVERRIDES Slice 1's strict
// exact `(provider, model)` lookup: `model` is ignored, every known-provider token
// is priced at its provider median, so notional cost is never $0. Unknown stored
// ids are read as "other", which has its own row; only registered providers
// without a row (cursor, antigravity) fall back to GLOBAL_AVG. Update these
// medians in a commit when prices drift; no runtime network. See spec §7.
const PROVIDER_RATE: Partial<Record<UsageProvider, ProviderRate>> = {
	claude: { inputPerM: 3, outputPerM: 15, cacheReadPerM: 0.3 }, // Anthropic median (sonnet-class)
	codex: { inputPerM: 1.25, outputPerM: 10, cacheReadPerM: 0.125 }, // OpenAI median (gpt-5-class)
	other: { inputPerM: 1.25, outputPerM: 10, cacheReadPerM: 0.125 }, // today only history of a retired agent that ran on the codex/OpenAI provider
};

const GLOBAL_AVG: ProviderRate = {
	inputPerM: 2,
	outputPerM: 12,
	cacheReadPerM: 0.2,
};

export function rateFor(provider: UsageProvider): ProviderRate {
	return PROVIDER_RATE[provider] ?? GLOBAL_AVG;
}
