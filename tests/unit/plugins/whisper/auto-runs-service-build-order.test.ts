import { describe, expect, it } from "vitest";
import type { AutoRunRow } from "../../../../shared/contracts/auto-runs";
import { makeRow } from "../helpers/make-auto-run-json";
import { makeAutoRunsService } from "../helpers/make-auto-runs-service";

/** What a build comes to; "again" builds the same reading once more. */
type Outcome = "rows" | "none" | "again rows" | "again none" | "list fails";
const OUTCOMES: Outcome[] = [
	"rows",
	"none",
	"again rows",
	"again none",
	"list fails",
];

const isAgain = (outcome: Outcome) => outcome.startsWith("again");
const givesRows = (outcome: Outcome) => outcome.endsWith("rows");
const settle = () => new Promise((resolve) => setImmediate(resolve));

/**
 * Begins the builds 1, 2, … after a good build 0 and ends them in the given
 * order, where 2 begins build 2 and -2 ends it. Returns what the board says.
 */
async function play(outcomes: Outcome[], steps: number[]) {
	const { service, list, buildRows } = makeAutoRunsService();
	const ends: (() => void)[] = [];
	const begin = (build: number, outcome: Outcome) => {
		const message = `failure ${build}`;
		if (outcome === "list fails") {
			list.mockResolvedValueOnce({ ok: false, reason: "failed", message });
		} else {
			buildRows.mockImplementationOnce(
				() =>
					new Promise<AutoRunRow[]>((resolve, reject) => {
						ends[build] = givesRows(outcome)
							? () => resolve([makeRow({ repoName: `rows ${build}` })])
							: () => reject(new Error(message));
					}),
			);
		}
		if (isAgain(outcome)) service.workspacesChanged();
		else service.refresh();
	};

	begin(0, "rows");
	service.setPluginStatus({
		state: "on-healthy",
		version: "0.25.0",
		limited: false,
	});
	await settle();
	for (const step of [0, ...steps]) {
		if (step > 0) begin(step, outcomes[step - 1]);
		else ends[-step]();
		await settle();
	}
	const state = service.getState();
	service.stop();
	const names = (rows: AutoRunRow[]) => rows.map((row) => row.repoName);
	if (state.kind === "ready") return { rows: names(state.runs) };
	if (state.kind !== "error") return state;
	return { rows: names(state.sidebarRuns), error: state.message };
}

/** The rule: only the order the builds began in counts. */
function expected(outcomes: Outcome[]) {
	const all: Outcome[] = ["rows", ...outcomes];
	const readingOf = (build: number): number =>
		isAgain(all[build]) ? readingOf(build - 1) : build;
	const shown = all.map(givesRows).lastIndexOf(true);
	const failures = all.map((_, build) => build).slice(shown + 1);
	if (failures.length === 0) return { rows: [`rows ${shown}`] };
	return {
		rows: new Set(failures.map(readingOf)).size > 1 ? [] : [`rows ${shown}`],
		error: `failure ${failures.at(-1)}`,
	};
}

/** Every way to begin the builds one after another and to end each that runs. */
function orders(
	outcomes: Outcome[],
	begun = 0,
	running: number[] = [],
): number[][] {
	const next = running.map((build) => -build);
	if (begun < outcomes.length) next.push(begun + 1);
	if (next.length === 0) return [[]];
	return next.flatMap((step) => {
		const runs = running.filter((build) => build !== -step);
		if (step > 0 && outcomes[step - 1] !== "list fails") runs.push(step);
		return orders(outcomes, Math.max(begun, step), runs).map((rest) => [
			step,
			...rest,
		]);
	});
}

/** Without a rebuild after a failed list, which never begins. */
function combinations(builds: number): Outcome[][] {
	if (builds === 0) return [[]];
	return combinations(builds - 1).flatMap((before) =>
		OUTCOMES.filter(
			(outcome) => !isAgain(outcome) || before.at(-1) !== "list fails",
		).map((outcome) => [...before, outcome]),
	);
}

describe("row builds that end in another order than they began", () => {
	it("two failed readings take the marks away when the older one ends last", async () => {
		expect(await play(["none", "none"], [1, 2, -2, -1])).toEqual({
			rows: [],
			error: "failure 2",
		});
	});

	it("rows that come late do not take back the failure of a newer reading", async () => {
		expect(await play(["rows", "none", "none"], [1, 2, 3, -2, -1, -3])).toEqual(
			{ rows: [], error: "failure 3" },
		);
	});

	it("the older rows are shown with the newer failure", async () => {
		expect(await play(["rows", "none"], [1, 2, -2, -1])).toEqual({
			rows: ["rows 1"],
			error: "failure 2",
		});
	});

	it("what the board says does not depend on the order the builds end in", async () => {
		const wrong: unknown[] = [];
		let played = 0;
		for (const builds of [1, 2, 3]) {
			for (const outcomes of combinations(builds)) {
				const want = expected(outcomes);
				for (const steps of orders(outcomes)) {
					const got = await play(outcomes, steps);
					played++;
					if (JSON.stringify(got) !== JSON.stringify(want)) {
						wrong.push({ outcomes, steps, got, want });
					}
				}
			}
		}
		expect(played).toBeGreaterThan(1000);
		expect(wrong.length, JSON.stringify(wrong.slice(0, 5), null, 1)).toBe(0);
	});
});
