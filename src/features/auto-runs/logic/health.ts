import type {
	AutoRunDetail,
	AutoRunFacts,
} from "../../../../shared/contracts/auto-runs";

export type RunHealth = {
	key:
		| "starting"
		| "working"
		| "quiet"
		| "limit"
		| "parked"
		| "halted"
		| "stalled"
		| "lost"
		| "setup"
		| "finished"
		| "canceled"
		| "unknown";
	word: string;
	needsOperator: boolean;
	tier: "actionRequired" | "ready" | null;
};

const unattended = { needsOperator: false, tier: null } as const;
const blocked = { needsOperator: true, tier: "actionRequired" } as const;

const WORKING: RunHealth = { key: "working", word: "working", ...unattended };
const QUIET: RunHealth = { key: "quiet", word: "quiet", ...unattended };

const BY_STATE = new Map<string, RunHealth>([
	["starting", { key: "starting", word: "starting", ...unattended }],
	["limit_wait", { key: "limit", word: "usage limit", ...unattended }],
	["parked", { key: "parked", word: "parked for you", ...blocked }],
	["halted", { key: "halted", word: "halted", ...blocked }],
	["stalled", { key: "stalled", word: "stalled", ...blocked }],
	["pair_lost", { key: "lost", word: "lost its agents", ...blocked }],
	["setup_failed", { key: "setup", word: "setup failed", ...blocked }],
	[
		"done",
		{
			key: "finished",
			word: "finished",
			needsOperator: true,
			tier: "ready",
		},
	],
	[
		"canceled",
		{ key: "canceled", word: "canceled", needsOperator: true, tier: null },
	],
]);

const ENDED_STATES = new Set(["done", "canceled", "setup_failed"]);

export function healthOf(run: AutoRunFacts): RunHealth {
	if (run.state === "running") return run.quiet === true ? QUIET : WORKING;
	return (
		BY_STATE.get(run.state) ?? {
			key: "unknown",
			word: run.state,
			...blocked,
		}
	);
}

export function isLive(run: AutoRunFacts): boolean {
	return !ENDED_STATES.has(run.state);
}

const sameInstant = (a: string, b: string) => Date.parse(a) === Date.parse(b);

// The list's `lastEntryAt` may be the other agent's, so it can only rule out
// that the holder acted since it got the turn, never say when it last did.
function quietSince(
	run: AutoRunFacts,
	detail: AutoRunDetail | null,
): string | null {
	const { turn, lastEntryAt } = run;
	if (turn === null) return null;
	const shown = detail?.run.quiet === true ? detail.run.turn : null;
	if (
		detail &&
		shown &&
		shown.agent === turn.agent &&
		sameInstant(shown.since, turn.since)
	) {
		const acted = detail.agents.find(
			(a) => a.agent === turn.agent,
		)?.lastEntryAt;
		if (!acted) return null;
		return Date.parse(acted) > Date.parse(turn.since) ? acted : turn.since;
	}
	if (lastEntryAt === null) return null;
	return Date.parse(lastEntryAt) <= Date.parse(turn.since) ? turn.since : null;
}

/** ISO time the age counts from, or null when it cannot be told. `detail` is null unless no refresh has failed since it was read. */
export function healthSince(
	run: AutoRunFacts,
	detail: AutoRunDetail | null,
): string | null {
	switch (healthOf(run).key) {
		case "working":
			return run.lastEntryAt;
		case "quiet":
			return quietSince(run, detail);
		default:
			return run.stateSince;
	}
}
