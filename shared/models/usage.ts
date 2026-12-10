import { AGENT_PROVIDERS, type AgentProviderId } from "./agent-provider.js";

// Live agents plus "other", which holds stored usage of agents that no longer
// exist. Only live drivers produce events, so "other" is never written into a
// stored bucket key.
export type UsageProvider = AgentProviderId | "other";

export type UsageProviderDisplay = {
	id: UsageProvider;
	label: string;
	brand: string;
};

// Order of stacked series and legends: registry order, then "other". Tables
// and rows sort by tokens instead.
export const USAGE_PROVIDER_DISPLAY: readonly UsageProviderDisplay[] = [
	...AGENT_PROVIDERS.map((p) => ({
		id: p.id,
		label: p.label,
		brand: p.brand,
	})),
	{ id: "other", label: "other", brand: "var(--provider-other)" },
];

export interface TokenTotals {
	input: number; // prompt-side: input + cache_creation (what you send)
	output: number; // what the model generates
	billable: number; // input + output (excludes cache reads)
	raw: number; // billable + cache reads
}

export interface UsageEvent {
	provider: AgentProviderId;
	timestampMs: number;
	cwd: string;
	sessionId: string;
	model: string;
	input: number;
	output: number;
	billable: number;
	raw: number;
}

export interface RateLimitWindow {
	usedPercent: number;
	windowMinutes: number;
	resetsAtMs: number;
}

export interface ProviderRateLimits {
	capturedAtMs: number;
	planType: string;
	primary: RateLimitWindow | null; // 5-hour
	secondary: RateLimitWindow | null; // weekly
}

export interface KnownWorktree {
	worktreeId: string;
	workspaceId: string;
	title: string;
	path: string;
}

export interface UsageRow {
	workspaceId: string | null; // null => untracked
	worktreeId: string | null;
	// Absolute worktree path — the stable cross-process identity. Worktree ids are
	// regenerated per listing (randomUUID), so the renderer matches rows by path.
	worktreePath: string | null;
	worktreeTitle: string;
	provider: UsageProvider;
	active: boolean; // true => worktree currently open in the app
	tokens: TokenTotals; // billable in THIS scope
	costUsd: number | null; // notional; null only if the provider has no rate at all
}

// Codex snapshots of the same rate-limit window report resets_at with a few
// seconds of jitter; distinct windows are hours apart.
export const CODEX_SAME_WINDOW_TOLERANCE_MS = 10 * 60_000;

export interface LimitGauge {
	provider: AgentProviderId;
	fiveHour: { percent: number; resetsAtMs: number | null };
	weekly: {
		percent: number;
		resetsAtMs: number | null;
		used: number | null;
		budget: number | null;
	};
}

export interface UsageConfig {
	chipRange: "week" | "month"; // persisted chip glance preference
	includeUntracked: boolean;
}

export type StoreKind = "jsonl-tree" | "sqlite-dir" | "none";
export type TimeSource = "per-event" | "file-mtime" | "none";
export type CwdSource = "in-line" | "dir-slug" | "none";

export interface ProviderTelemetryCapabilities {
	tokenLog: boolean; // emits parseable per-turn token usage on disk
	storeKind: StoreKind;
	timeSource: TimeSource; // claude/codex = "per-event"; inert = "none"
	cwdSource: CwdSource; // "in-line" for all live drivers; "dir-slug" survives only in historic ledger buckets
	nativeLimits: boolean; // codex = true
}

export interface ProviderTelemetryInfo {
	id: AgentProviderId;
	label: string;
	brand: string; // identity from providerDef()
	capabilities: ProviderTelemetryCapabilities;
	hasData: boolean; // produced >= 1 event this run
}

export interface CostSnapshot {
	perProvider: Partial<Record<UsageProvider, number>>; // priced notional $ (absent => "—")
	total: number; // sum of priced $; excludes unpriced tokens
	currency: "USD";
	notional: true;
	unpricedTokens: number; // billable tokens whose (provider, model) had no rate
}

export interface DailyPoint {
	dayStartMs: number;
	tokens: Partial<Record<UsageProvider, number>>; // per-provider billable
}

export type UsageScope = "session" | "week" | "month" | "all-time";

export interface ScopeRollupRow {
	provider: UsageProvider;
	tokens: number; // billable in this scope
	costUsd: number | null; // notional; null only if the provider has no rate at all
}

export interface ScopeData {
	scope: UsageScope;
	totalTokens: number; // billable across the scope
	byProvider: ScopeRollupRow[]; // provider roll-up, sorted desc by tokens
	rows: UsageRow[]; // workspace/worktree breakdown for THIS scope
	cost: CostSnapshot; // priced for THIS scope
}

export interface HourlyPoint {
	hourStartMs: number;
	tokens: Partial<Record<UsageProvider, number>>;
}

export interface UsageRangeQuery {
	fromMs: number;
	toMs: number;
}

export interface UsageRangeData {
	// SPARSE: one point per local day WITH ledger data in [fromMs, toMs) —
	// NOT one point per calendar day in the window. A day absent from this
	// array had zero usage (render it as an empty/zero column, don't skip
	// it — see services/usage/range.ts's buildRangeResult). Consumers that
	// fold `days` onto a fixed set of domain buckets (e.g. chart columns)
	// must look each day up by its OWN dayStartMs key, never assume
	// index-alignment with a dense day sequence.
	days: DailyPoint[];
	byWorkspace: UsageRow[];
	byProvider: ScopeRollupRow[];
	cost: CostSnapshot;
	earliestDayMs: number | null;
}

export type UsageRangeResult =
	| ({ ok: true } & UsageRangeData)
	| { ok: false; reason: "disabled" | "timeout" };

export interface UsageSnapshot {
	generatedAtMs: number;
	providers: ProviderTelemetryInfo[]; // identity + capabilities + hasData
	scopes: Record<UsageScope, ScopeData>;
	seriesDaily: DailyPoint[]; // by provider, ~35d -> Week/Month chart
	seriesHourly: HourlyPoint[]; // by provider, this run -> Session chart
	codexLimits: LimitGauge | null;
	config: UsageConfig;
}
