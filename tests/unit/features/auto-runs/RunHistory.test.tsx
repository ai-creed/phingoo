// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AutoRunHistoryItem } from "../../../../shared/contracts/auto-runs.js";
import { RunHistory } from "../../../../src/features/auto-runs/components/RunHistory.js";
import { makeRow } from "../../plugins/helpers/make-auto-run-json.js";

const NOW = new Date(2026, 11, 9, 20, 0).getTime();
const at = new Date(2026, 11, 9, 9, 5).toISOString();
const row = makeRow({ run: { maxJudgementResumes: 2 } });

const item = (
	kind: string,
	over: Partial<AutoRunHistoryItem> = {},
): AutoRunHistoryItem => ({
	kind,
	at,
	reason: null,
	message: null,
	number: null,
	originName: "another session",
	...over,
});

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(NOW);
});

afterEach(() => vi.useRealTimers());

const draw = (history: AutoRunHistoryItem[]) =>
	render(<RunHistory row={row} history={history} />).container;

const partsOf = (root: Element) =>
	[...root.querySelectorAll(".hx")].map((el) =>
		[".hx-k", ".hx-who", ".hx-t"].map(
			(selector) => el.querySelector(selector)?.textContent ?? null,
		),
	);

describe("RunHistory", () => {
	it("history", () => {
		const root = draw([
			item("halt", { reason: "max rounds" }),
			item("halt"),
			item("judgement_resume", {
				number: 1,
				originName: "desmondos · claude",
				reason: "max rounds",
				message: "Continue from Task 13.",
			}),
			item("operator_resume", {
				originName: "desmondos · claude",
				message: "Fix and resume.",
			}),
			item("operator_resume"),
			item("restart"),
			item("parked", { reason: "both resumes used" }),
			item("parked"),
			item("limit_wait"),
			item("limit_resumed"),
			item("limit_wait_expired"),
			item("limit_wait_abandoned"),
			item("something_new"),
		]);
		expect(partsOf(root)).toEqual([
			["halted", null, "max rounds"],
			["halted", null, "whisper gives no reason."],
			[
				"resumed by the supervisor",
				"judgement resume 1 of 2 · desmondos · claude",
				"Continue from Task 13.",
			],
			["resumed by you", "you · desmondos · claude", "Fix and resume."],
			["resumed by you", "you · another session", null],
			["restarted", null, null],
			["parked · both resumes used", null, null],
			["parked", null, null],
			["waiting on a usage limit", null, null],
			["usage limit wait over", null, null],
			["usage limit wait expired", null, null],
			["usage limit wait abandoned", null, null],
			["something_new", null, null],
		]);
		expect(root.querySelector(".tm")!.textContent).toBe("09:05");
		expect(root.querySelector(".rv-sec-hd")!.textContent).toBe(
			"halts and resumes (2)",
		);
		expect(root.textContent).not.toContain("restarted · another");
	});

	it("says so when there are none", () => {
		const root = draw([]);
		expect(root.querySelector(".hx-none")!.textContent).toBe(
			"No halts so far. This run has not needed anyone.",
		);
		expect(root.querySelector(".rv-sec-hd")!.textContent).toBe(
			"halts and resumes (0)",
		);
	});
});
