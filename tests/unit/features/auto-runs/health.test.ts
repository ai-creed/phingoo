import { describe, expect, it } from "vitest";
import type { AutoRunDetail } from "../../../../shared/contracts/auto-runs";
import type { AutoRun } from "../../../../shared/models/auto-run";
import {
	healthOf,
	healthSince,
	isLive,
} from "../../../../src/features/auto-runs/logic/health";
import {
	makeRow,
	makeRun,
	makeShow,
} from "../../plugins/helpers/make-auto-run-json";

const factsOf = (over: Partial<AutoRun> = {}) => makeRow({ run: over }).run;

const TURN_SINCE = "2026-12-09T18:30:00.000Z";
const BEFORE_TURN = "2026-12-09T18:00:00.000Z";
const AFTER_TURN = "2026-12-09T19:00:00.000Z";
const LATER_STILL = "2026-12-09T19:40:00.000Z";

function detailOf(
	over: Partial<AutoRun>,
	lastEntryAt: { claude: string | null; codex: string | null },
): AutoRunDetail {
	const show = makeShow(makeRun(over));
	return {
		run: factsOf(over),
		agents: show.agents.map(({ sessionLog: _sessionLog, ...agent }) => ({
			...agent,
			lastEntryAt: lastEntryAt[agent.agent as "claude" | "codex"],
			peek: "attached" as const,
		})),
		phases: show.phases,
		history: [],
	};
}

describe("healthOf", () => {
	it.each([
		["starting", null, "starting", "starting", false, null],
		["running", false, "working", "working", false, null],
		["running", null, "working", "working", false, null],
		["running", true, "quiet", "quiet", false, null],
		["limit_wait", null, "limit", "usage limit", false, null],
		["parked", null, "parked", "parked for you", true, "actionRequired"],
		["halted", null, "halted", "halted", true, "actionRequired"],
		["stalled", null, "stalled", "stalled", true, "actionRequired"],
		["pair_lost", null, "lost", "lost its agents", true, "actionRequired"],
		["setup_failed", null, "setup", "setup failed", true, "actionRequired"],
		["done", null, "finished", "finished", true, "ready"],
		["canceled", null, "canceled", "canceled", true, null],
		["hibernating", null, "unknown", "hibernating", true, "actionRequired"],
		// A state that names an Object.prototype member is still just unknown.
		["constructor", null, "unknown", "constructor", true, "actionRequired"],
	] as const)(
		"health table: %s, quiet %s",
		(state, quiet, key, word, needsOperator, tier) => {
			expect(healthOf(factsOf({ state, quiet }))).toEqual({
				key,
				word,
				needsOperator,
				tier,
			});
		},
	);

	it("quiet alone picks the word of a running run", () => {
		expect(healthOf(factsOf({ quiet: true, lastEntryAt: null })).word).toBe(
			"quiet",
		);
		expect(healthOf(factsOf({ quiet: false, lastEntryAt: null })).word).toBe(
			"working",
		);
	});
});

describe("isLive", () => {
	it("isLive is false for done, canceled and setup_failed only", () => {
		for (const state of ["done", "canceled", "setup_failed"]) {
			expect(isLive(factsOf({ state }))).toBe(false);
		}
		for (const state of [
			"starting",
			"running",
			"limit_wait",
			"parked",
			"halted",
			"stalled",
			"pair_lost",
			"hibernating",
		]) {
			expect(isLive(factsOf({ state }))).toBe(true);
		}
	});
});

describe("healthSince", () => {
	const stateSince = "2026-12-09T19:10:00.000Z";

	it("the age counts from the source section 2 names", () => {
		const lastEntryAt = LATER_STILL;
		expect(healthSince(factsOf({ stateSince, lastEntryAt }), null)).toBe(
			lastEntryAt,
		);
		for (const state of [
			"starting",
			"limit_wait",
			"halted",
			"done",
			"hibernating",
		]) {
			expect(
				healthSince(factsOf({ state, stateSince, lastEntryAt }), null),
			).toBe(stateSince);
		}
		expect(healthSince(factsOf({ lastEntryAt: null }), null)).toBeNull();
		expect(
			healthSince(factsOf({ state: "halted", stateSince: null }), null),
		).toBeNull();
	});

	it("quiet start from show: the holder's lastEntryAt when it is later than turn.since", () => {
		const over = { quiet: true, lastEntryAt: LATER_STILL };
		const detail = detailOf(over, {
			claude: AFTER_TURN,
			codex: LATER_STILL,
		});
		expect(healthSince(factsOf(over), detail)).toBe(AFTER_TURN);
	});

	it("quiet start from show: turn.since when it is later than both agents' entries", () => {
		// The list cannot tell here, so the answer can only come from the show.
		const over = { quiet: true, lastEntryAt: null };
		const detail = detailOf(over, {
			claude: BEFORE_TURN,
			codex: BEFORE_TURN,
		});
		expect(healthSince(factsOf(over), detail)).toBe(TURN_SINCE);
	});

	it("quiet start from show: null when the holder has no lastEntryAt", () => {
		const over = { quiet: true, lastEntryAt: BEFORE_TURN };
		const detail = detailOf(over, { claude: null, codex: BEFORE_TURN });
		expect(healthSince(factsOf(over), detail)).toBeNull();
	});

	it("quiet start from show: another turn than the list's falls back to the list's rule", () => {
		const over = { quiet: true, lastEntryAt: BEFORE_TURN };
		const entries = { claude: LATER_STILL, codex: LATER_STILL };
		const turn = {
			agent: "claude",
			role: "implementer",
			round: 1,
			since: TURN_SINCE,
		};
		for (const other of [
			{ ...turn, agent: "codex" },
			{ ...turn, since: BEFORE_TURN },
			null,
		]) {
			const detail = detailOf({ ...over, turn: other }, entries);
			expect(healthSince(factsOf(over), detail)).toBe(TURN_SINCE);
		}
		const noLongerQuiet = detailOf({ ...over, quiet: false }, entries);
		expect(healthSince(factsOf(over), noLongerQuiet)).toBe(TURN_SINCE);
	});

	it("quiet start from the list: turn.since when lastEntryAt is earlier", () => {
		const run = factsOf({ quiet: true, lastEntryAt: BEFORE_TURN });
		expect(healthSince(run, null)).toBe(TURN_SINCE);
	});

	it("quiet start from the list: turn.since when lastEntryAt is equal", () => {
		// The same instant written without milliseconds: a string comparison
		// would call it later.
		const run = factsOf({
			quiet: true,
			lastEntryAt: "2026-12-09T18:30:00Z",
		});
		expect(healthSince(run, null)).toBe(TURN_SINCE);
	});

	it("quiet start from the list: null when the other agent wrote a minute ago", () => {
		const run = factsOf({ quiet: true, lastEntryAt: LATER_STILL });
		expect(healthSince(run, null)).toBeNull();
	});

	it("quiet start from the list: null when lastEntryAt is null", () => {
		const run = factsOf({ quiet: true, lastEntryAt: null });
		expect(healthSince(run, null)).toBeNull();
	});

	it("cannot tell a quiet start without an open turn", () => {
		const run = factsOf({ quiet: true, turn: null });
		expect(healthSince(run, null)).toBeNull();
	});
});
