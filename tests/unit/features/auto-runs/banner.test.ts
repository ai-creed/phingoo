import { describe, expect, it } from "vitest";
import { bannerOf } from "../../../../src/features/auto-runs/logic/banner";
import { makeRow } from "../../plugins/helpers/make-auto-run-json";

const WORKTREE = "Its worktree is still here to review, merge or remove.";
const NO_REASON = "whisper gives no reason.";

describe("bannerOf", () => {
	it.each([
		["parked", "warning", "Parked for you 22m ago", NO_REASON],
		["halted", "danger", "Halted 22m ago", NO_REASON],
		["stalled", "danger", "Stalled 22m ago", NO_REASON],
		["pair_lost", "danger", "Lost its agents 22m ago", NO_REASON],
		["setup_failed", "danger", "Setup failed 22m ago", NO_REASON],
		["done", "info", "Finished 22m ago", WORKTREE],
		["canceled", "info", "Canceled 22m ago", WORKTREE],
		[
			"running",
			"warning",
			"Quiet for 22m",
			"claude holds the turn and has shown no activity for 22m.",
		],
		[
			"limit_wait",
			"info",
			"Waiting on a usage limit for 22m",
			"The run resumes by itself when the limit resets.",
		],
	] as const)("banner sentences: %s", (state, tone, title, fixed) => {
		const quiet = state === "running";
		const bare = makeRow({ run: { state, quiet, reason: null } }).run;
		expect(bannerOf(bare, "22m")).toEqual({ title, text: fixed, tone });
		const told = makeRow({ run: { state, quiet, reason: "why" } }).run;
		// An ended fixture run has no turn, which no ended sentence needs.
		expect(bannerOf(told, "22m")).toEqual({ title, text: "why", tone });
	});

	it.each([
		["parked", "Parked for you"],
		["done", "Finished"],
		["limit_wait", "Waiting on a usage limit"],
	])("leaves the age out of the %s title when it has none", (state, title) => {
		const { run } = makeRow({ run: { state } });
		expect(bannerOf(run, null)?.title).toBe(title);
	});

	it("says whisper reports a quiet run when its age is not known", () => {
		const { run } = makeRow({ run: { quiet: true } });
		expect(bannerOf(run, null)).toEqual({
			title: "Quiet",
			text: "claude holds the turn, and whisper reports it as quiet.",
			tone: "warning",
		});
	});

	it("no banner for working or starting", () => {
		for (const over of [
			{ state: "running", quiet: false },
			{ state: "running", quiet: null },
			{ state: "starting" },
			{ state: "hibernating" },
		]) {
			const { run } = makeRow({ run: { ...over, reason: "why" } });
			expect(bannerOf(run, "22m")).toBeNull();
		}
	});
});
