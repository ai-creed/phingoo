// @vitest-environment node
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { emptyTotals } from "../../../services/usage/ledger.js";
import { claudeDriver } from "../../../services/usage/providers/claude.js";
import {
	loadPersistedState,
	persistSweepState,
	sweepFiles,
	type SweepState,
} from "../../../services/usage/sweep.js";
import * as old from "../../fixtures/usage-v2.0.0.mjs";

const DAY_MS = 86_400_000;
const GONE_KEY = "/gone\0ezio\0gpt-5-codex";

const header = JSON.stringify({ type: "session", cwd: "/w", id: "a" });
const turn = JSON.stringify({
	kind: "turn_usage",
	model: "gpt-5-codex",
	usage: { input: 100, output: 50 },
});
const haxLog = (turns: number): string =>
	[header, ...Array.from({ length: turns }, () => turn)].join("\n") + "\n";

function setup(turns: number, ageMs = 0) {
	const home = mkdtempSync(join(tmpdir(), "downgrade-"));
	const haxFile = join(home, ".local/state/hax/sessions/d/s.jsonl");
	mkdirSync(dirname(haxFile), { recursive: true });
	writeFileSync(haxFile, haxLog(turns));
	if (ageMs) {
		const t = (Date.now() - ageMs) / 1000;
		utimesSync(haxFile, t, t);
	}
	return { home, haxFile, statePath: join(home, "usage-ledger.json") };
}

const rawTotal = (state: SweepState): number => {
	let n = 0;
	for (const buckets of state.ledger.days.values())
		for (const t of buckets.values()) n += t.raw;
	return n;
};

const bucketsOf = (state: SweepState) =>
	[...state.ledger.days].map(([day, buckets]) => [day, [...buckets]]);

const goneBucket = (state: SweepState) => {
	for (const buckets of state.ledger.days.values()) {
		const t = buckets.get(GONE_KEY);
		if (t) return t;
	}
	return undefined;
};

async function oldSweepAndSave(home: string, statePath: string) {
	const state = old.loadPersistedState(statePath);
	const result = await old.sweepFiles(state, [old.ezioDriver], home, 0, 8);
	old.saveState(statePath, state.ledger, state.offsets, state.codexLimits);
	return { state, result };
}

async function newSweepAndSave(home: string, statePath: string) {
	const state = loadPersistedState(statePath);
	await sweepFiles(state, [claudeDriver], home, 0, 8);
	persistSweepState(statePath, state, Date.now());
}

describe("downgrade to 2.0.0", () => {
	it("an unchanged hax file gives the same totals after a downgrade", async () => {
		const { home, statePath } = setup(1);
		const { state: oldFirst } = await oldSweepAndSave(home, statePath);
		expect(rawTotal(oldFirst)).toBe(150);

		await newSweepAndSave(home, statePath);

		const oldAgain = old.loadPersistedState(statePath);
		await old.sweepFiles(oldAgain, [old.ezioDriver], home, 0, 8);
		expect(rawTotal(oldAgain)).toBe(150);
		expect(bucketsOf(oldAgain)).toEqual(bucketsOf(oldFirst));
	});

	it("a stale hax file truncated after the save is corrected, not rebuilt", async () => {
		const { home, haxFile, statePath } = setup(2, 40 * DAY_MS);
		const { state: oldFirst } = await oldSweepAndSave(home, statePath);
		expect(rawTotal(oldFirst)).toBe(300);

		const day = oldFirst.ledger.days.keys().next().value as number;
		const gone = emptyTotals();
		gone.raw = 1000;
		oldFirst.ledger.days.get(day)!.set(GONE_KEY, gone);
		old.saveState(statePath, oldFirst.ledger, oldFirst.offsets, null);

		await newSweepAndSave(home, statePath);
		writeFileSync(haxFile, haxLog(1));
		// Must differ from the mtime stored at save time: the scanner skips a file
		// whose mtime is unchanged, whatever its size.
		const t = (Date.now() - 39 * DAY_MS) / 1000;
		utimesSync(haxFile, t, t);

		const oldAgain = old.loadPersistedState(statePath);
		const result = await old.sweepFiles(oldAgain, [old.ezioDriver], home, 0, 8);
		expect(result.rebuilt).toBe(false);
		expect(rawTotal(oldAgain)).toBe(1150);
		expect(goneBucket(oldAgain)?.raw).toBe(1000);
	});
});
