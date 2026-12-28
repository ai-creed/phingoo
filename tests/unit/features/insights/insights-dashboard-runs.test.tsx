// @vitest-environment jsdom
// Must stay ahead of anything that loads xterm.
import "../../terminals/helpers/canvas-stub.js";
import {
	act,
	fireEvent,
	render,
	renderHook,
	screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AutoRunsState } from "../../../../shared/contracts/auto-runs.js";
import { InsightsDashboard } from "../../../../src/features/insights/InsightsDashboard.js";
import { useInsightsOverlayState } from "../../../../src/features/insights/memory/hooks/use-insights-overlay-state.js";
import { makeRow } from "../../plugins/helpers/make-auto-run-json.js";

const handlers = {
	onClose: () => {},
	onDetach: () => {},
	onReattach: () => {},
	onOpenSettings: () => {},
};

let push: (state: AutoRunsState) => void;

function stubApi(state: AutoRunsState, over: { insightsFail?: boolean } = {}) {
	const off = vi.fn();
	(window as unknown as { phingoo: unknown }).phingoo = {
		insights: {
			coverageAnchors: vi.fn().mockResolvedValue(
				over.insightsFail
					? { ok: false, reason: "query-failed" }
					: {
							ok: true,
							data: {
								firstCaptureAt: null,
								appRetainedSinceMs: null,
								runsRetainedSinceMs: null,
							},
						},
			),
			queryAppTimeSeries: vi.fn().mockResolvedValue({
				ok: true,
				data: { buckets: [], completeness: "unknown" },
			}),
			query: vi.fn().mockResolvedValue({
				ok: true,
				data: { runs: [], completeness: "unknown" },
			}),
			completedRunCount: vi.fn().mockResolvedValue(null),
		},
		usage: {
			queryRange: vi.fn().mockResolvedValue({ ok: false, reason: "disabled" }),
		},
		autoRuns: {
			getState: vi.fn().mockResolvedValue(state),
			onState: vi.fn((cb: (next: AutoRunsState) => void) => {
				push = cb;
				return off;
			}),
			setView: vi.fn().mockResolvedValue(undefined),
			refresh: vi.fn().mockResolvedValue(undefined),
		},
	};
	return { off };
}

const ready = (states: string[]): AutoRunsState => ({
	kind: "ready",
	runs: states.map((state, i) => makeRow({ run: { id: `r${i}`, state } })),
	readAt: Date.now(),
	shownRoot: null,
});

async function show(
	props: Partial<Parameters<typeof InsightsDashboard>[0]> = {},
) {
	const rendered = render(
		<InsightsDashboard
			host="overlay"
			workspaces={[]}
			{...handlers}
			{...props}
		/>,
	);
	await act(async () => {});
	return rendered;
}

const tab = (name: RegExp) => screen.getByRole("button", { name });
const runsTab = () => tab(/^runs/);

describe("InsightsDashboard runs tab", () => {
	beforeEach(() => {
		vi.restoreAllMocks();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it.each(["overlay", "window"] as const)(
		"the runs tab is there for the %s host",
		async (host) => {
			stubApi(ready([]));
			await show({ host });
			fireEvent.click(runsTab());
			await act(async () => {});
			expect(screen.getByText("No auto-runs in flight")).toBeInTheDocument();
		},
	);

	it("tab order is overview, workspaces, runs, memory and runs has no range control", async () => {
		stubApi(ready([]));
		await show();
		expect(
			[...runsTab().parentElement!.children].map((b) => b.textContent),
		).toEqual(["overview", "workspaces", "runs", "memory"]);
		fireEvent.click(runsTab());
		await act(async () => {});
		expect(screen.queryByRole("button", { name: "today" })).toBeNull();
		fireEvent.click(tab(/^overview/));
		expect(screen.getByRole("button", { name: "today" })).toBeInTheDocument();
	});

	it("the tab counts the runs that need the operator", async () => {
		stubApi(ready(["halted", "running", "done", "running", "starting"]));
		await show();
		expect(runsTab().querySelector(".n")!.textContent).toBe("2");
		act(() => push(ready(["running"])));
		expect(runsTab().textContent).toBe("runs");
		act(() =>
			push({
				kind: "error",
				message: "no",
				failedAt: Date.now(),
				sidebarRuns: [makeRow({ run: { state: "halted" } })],
			}),
		);
		expect(runsTab().textContent).toBe("runs");
	});

	it("a failed insights read leaves the runs tab alone", async () => {
		stubApi(ready(["running"]), { insightsFail: true });
		await show();
		expect(screen.getByText("insights store unavailable")).toBeInTheDocument();
		fireEvent.click(runsTab());
		await act(async () => {});
		expect(screen.queryByText("insights store unavailable")).toBeNull();
		expect(screen.getByTestId("insights-dashboard").className).not.toContain(
			"state-",
		);
		expect(document.querySelectorAll("[data-run-id]")).toHaveLength(1);
		expect(document.querySelectorAll(".idb-foot")).toHaveLength(1);
		expect(screen.queryByText(/local store · no network/)).toBeNull();
	});

	it("opens on the requested run and forgets it once a tab is chosen", async () => {
		const { off } = stubApi(ready(["running"]));
		const rendered = await show({
			initialView: { view: "runs", runId: "r0" },
		});
		expect(screen.getByTestId("run-view")).toBeInTheDocument();
		fireEvent.click(tab(/^overview/));
		fireEvent.click(runsTab());
		await act(async () => {});
		expect(screen.queryByTestId("run-view")).toBeNull();
		rendered.unmount();
		expect(off).toHaveBeenCalled();
	});

	it("a push that arrives before the first answer wins over it", async () => {
		stubApi(ready(["halted"]));
		const api = (
			window as unknown as {
				phingoo: { autoRuns: { getState: ReturnType<typeof vi.fn> } };
			}
		).phingoo.autoRuns;
		let answer: (state: AutoRunsState) => void = () => {};
		api.getState.mockReturnValue(
			new Promise((resolve) => {
				answer = resolve;
			}),
		);
		await show();
		act(() => push(ready(["halted", "halted"])));
		await act(async () => answer(ready([])));
		expect(runsTab().querySelector(".n")!.textContent).toBe("2");
	});
});

describe("useInsightsOverlayState openRun", () => {
	it("opens on the run and remounts on a repeat request", () => {
		const { result } = renderHook(() => useInsightsOverlayState());
		act(() => result.current.openRun("ar_1"));
		expect(result.current.open).toBe(true);
		expect(result.current.initialView).toEqual({
			view: "runs",
			runId: "ar_1",
		});
		const first = result.current.viewRequest;
		act(() => result.current.openRun("ar_1"));
		expect(result.current.viewRequest).toBe(first + 1);
		act(() => result.current.openDashboard());
		expect(result.current.initialView).toBeUndefined();
	});
});
