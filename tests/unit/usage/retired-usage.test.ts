import { describe, expect, it } from "vitest";
import {
	bucketKey,
	createLedger,
	createSession,
	dailySeries,
	isRetiredBucketKey,
	startOfLocalDay,
} from "../../../services/usage/ledger.js";
import { buildRangeResult } from "../../../services/usage/range.js";
import { buildSnapshot } from "../../../services/usage/snapshot.js";
import type { AgentProviderId } from "../../../shared/models/agent-provider.js";

const NOW = Date.now();
const DAY_MS = startOfLocalDay(NOW);
const raw = (provider: string) =>
	bucketKey("/w", provider as AgentProviderId, "m1");
const totals = (
	input: number,
	output: number,
	billable: number,
	rawTotal: number,
) => ({
	input,
	output,
	billable,
	raw: rawTotal,
});

function ledgerWith(providers: string[]) {
	const all: Record<string, ReturnType<typeof totals>> = {
		ezio: totals(1_000_000, 100_000, 1_100_000, 1_300_000),
		mystery: totals(10, 0, 10, 10),
		claude: totals(5, 0, 5, 5),
	};
	const ledger = createLedger();
	ledger.days.set(
		DAY_MS,
		new Map(providers.map((p) => [raw(p), { ...all[p] }])),
	);
	return ledger;
}

const range = { fromMs: DAY_MS, toMs: DAY_MS + 86_400_000 + 1 };

describe("retired provider usage", () => {
	it("flags only the retired bucket key", () => {
		expect(isRetiredBucketKey(raw("ezio"))).toBe(true);
		expect(isRetiredBucketKey(raw("mystery"))).toBe(false);
		expect(isRetiredBucketKey(raw("claude"))).toBe(false);
	});

	it("prices the retired bucket at the old rate under other", () => {
		const r = buildRangeResult(ledgerWith(["ezio"]), [], [], range);
		expect(r.byProvider).toEqual([
			{
				provider: "other",
				tokens: 1_100_000,
				costUsd: expect.closeTo(2.275, 6),
			},
		]);
	});

	it("adds retired and unknown usage into one other row", () => {
		const ledger = ledgerWith(["ezio", "mystery", "claude"]);
		const r = buildRangeResult(ledger, [], [], range);
		expect(r.byProvider.find((p) => p.provider === "other")?.tokens).toBe(
			1_100_010,
		);
		expect(r.days[0].tokens).toEqual({ other: 1_100_010, claude: 5 });
		const rows = r.byWorkspace.filter((w) => w.provider === "other");
		expect(rows.reduce((s, w) => s + w.tokens.billable, 0)).toBe(1_100_010);

		const series = dailySeries(ledger, NOW);
		expect(series[series.length - 1].tokens.other).toBe(1_100_010);

		const snap = buildSnapshot({
			ledger,
			session: createSession(),
			known: [],
			activeWorktreeIds: [],
			includeUntracked: true,
			chipRange: "week",
			nowMs: NOW,
			providersWithData: new Set(),
			codexLimits: null,
		});
		expect(
			snap.scopes.month.byProvider.find((p) => p.provider === "other")?.tokens,
		).toBe(1_100_010);
	});
});
