// @vitest-environment jsdom
// Must stay ahead of anything that loads xterm.
import "../../terminals/helpers/canvas-stub.js";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
	AutoRunRow,
	AutoRunsState,
} from "../../../../shared/contracts/auto-runs.js";
import type { InsightsMemoryStatusSnapshot } from "../../../../shared/contracts/commands.js";
import type { PluginRuntimeStatus } from "../../../../shared/models/ecosystem-plugin.js";
import { RunsView } from "../../../../src/features/auto-runs/components/RunsView.js";
import { makeRow } from "../../plugins/helpers/make-auto-run-json.js";

const NOW = Date.parse("2026-12-09T20:00:00.000Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const MINUTE = 60_000;

const setView = vi.fn().mockResolvedValue(undefined);
const refresh = vi.fn().mockResolvedValue(undefined);
const completedRunCount = vi.fn();
const getStatus = vi.fn();
let pushStatus: (status: InsightsMemoryStatusSnapshot) => void = () => {};

async function setCapture(captureOn: boolean) {
	await act(async () => pushStatus({ captureOn, status: null }));
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(NOW);
	setView.mockClear();
	refresh.mockClear();
	completedRunCount.mockReset().mockResolvedValue(null);
	getStatus.mockReset().mockResolvedValue({ captureOn: true, status: null });
	(window as unknown as { phingoo: unknown }).phingoo = {
		autoRuns: { setView, refresh },
		insights: {
			completedRunCount,
			memory: {
				getStatus,
				onStatus: (listener: typeof pushStatus) => {
					pushStatus = listener;
					return () => {};
				},
			},
		},
	};
});

afterEach(() => {
	vi.useRealTimers();
});

function ready(
	runs: AutoRunRow[],
	over: { readAt?: number; shownRoot?: string | null } = {},
): AutoRunsState {
	return { kind: "ready", runs, readAt: NOW, shownRoot: null, ...over };
}

type Props = Partial<Parameters<typeof RunsView>[0]>;

const view = (state: AutoRunsState, props: Props = {}) => (
	<RunsView
		host="overlay"
		state={state}
		initialRunId={null}
		onOpenPlugins={() => {}}
		{...props}
	/>
);

// Lets the footer's count resolve inside act.
async function show(state: AutoRunsState, props: Props = {}) {
	const rendered = render(view(state, props));
	await act(async () => {});
	return rendered;
}

const rowOf = (id: string) =>
	document.querySelector<HTMLElement>(`[data-run-id="${id}"]`)!;
const rowIds = () =>
	[...document.querySelectorAll("[data-run-id]")].map((el) =>
		el.getAttribute("data-run-id"),
	);
const textOf = (selector: string) =>
	document.querySelector(selector)?.textContent ?? null;

const run = (id: string, over: Parameters<typeof makeRow>[0] = {}) =>
	makeRow({ ...over, run: { id, ...over.run } });

describe("RunsView board", () => {
	it("lists every run once, in order, and draws no empty group", async () => {
		const listed = (id: string, state: string, name: string, age: number) =>
			run(id, { run: { state, name, createdAt: ago(age * MINUTE) } });
		// Within each group the list's order is neither the order by id, by name
		// nor by age, either way round.
		const rows = [
			listed("e", "running", "kappa", 2),
			listed("b", "halted", "gamma", 2),
			listed("f", "running", "delta", 3),
			listed("c", "canceled", "alpha", 3),
			listed("d", "limit_wait", "epsilon", 1),
			listed("a", "parked", "beta", 1),
		];
		const { rerender } = await show(ready(rows));
		expect(rowIds()).toEqual(["b", "c", "a", "e", "f", "d"]);
		expect(screen.getByText("needs you (3)")).toBeInTheDocument();
		expect(screen.getByText("in flight (3)")).toBeInTheDocument();

		rerender(view(ready([rows[0], rows[4]])));
		expect(rowIds()).toEqual(["e", "d"]);
		expect(screen.queryByText(/^needs you \(/)).not.toBeInTheDocument();

		rerender(view(ready([rows[1]])));
		expect(rowIds()).toEqual(["b"]);
		expect(screen.queryByText(/^in flight \(/)).not.toBeInTheDocument();
	});

	it("an unknown state is in needs you with its raw word", async () => {
		await show(ready([run("a", { run: { state: "melted" } })]));
		expect(screen.getByText("needs you (1)")).toBeInTheDocument();
		const word = rowOf("a").querySelector(".hw")!;
		expect(word).toHaveClass("hw--unknown");
		expect(word.textContent).toContain("melted");
	});

	it("a row shows every column", async () => {
		await show(
			ready([
				run("a", {
					run: {
						name: "board-work",
						lastEntryAt: ago(2 * MINUTE),
						createdAt: ago(100 * MINUTE),
					},
					workspace: {
						workspaceId: "ws-1",
						name: "desmondos",
						worktreeId: "wt-1",
					},
				}),
				run("b", { run: { turn: null, phase: null, supervisor: null } }),
			]),
		);
		const row = rowOf("a");
		expect(row.querySelector(".hw")).toHaveClass("hw--working");
		expect(row.querySelector(".hw")!.textContent).toBe("working· 2m ago");
		expect(row.querySelector(".rb-name")!.textContent).toBe("board-work");
		expect(row.textContent).toContain("desmondos · SDD");
		expect(row.textContent).toContain("plan execution · task 61 of 66");
		expect(row.querySelector(".ag--claude")!.textContent).toBe("claude");
		expect(row.textContent).toContain("ai-cortex · claude");
		expect(row.querySelector(".rb-r")!.textContent).toBe("1h 40m");

		expect(rowOf("b").textContent).toContain("no open turn");
		expect(rowOf("b").textContent).toContain("not started");
		expect(rowOf("b").textContent).toContain("nobody is watching");
		expect(rowOf("b").querySelector(".unwatched")).not.toBeNull();
	});

	it("ages and the refresh text move on with time", async () => {
		await show(ready([run("a", { run: { lastEntryAt: ago(5000) } })]));
		expect(rowOf("a").textContent).toContain("5s ago");
		act(() => vi.advanceTimersByTime(3000));
		expect(rowOf("a").textContent).toContain("8s ago");
		expect(textOf(".idb-foot")).toContain("refreshed 3s ago");
	});

	it("a quiet row with no provable start has no age", async () => {
		await show(
			ready([
				run("a", {
					run: {
						quiet: true,
						lastEntryAt: ago(MINUTE),
						turn: {
							agent: "claude",
							role: "implementer",
							round: 1,
							since: ago(9 * MINUTE),
						},
					},
				}),
			]),
		);
		expect(rowOf("a").querySelector(".hw")!.textContent).toBe("quiet");
	});

	it("a run of no workspace says so", async () => {
		await show(
			ready([run("a", { workspace: null, repoName: "elsewhere-repo" })]),
		);
		expect(rowOf("a").textContent).toContain(
			"elsewhere-repo · SDD · not a workspace",
		);
	});

	it("a reason is cut on the row and whole in its title", async () => {
		const reason = "first line of the reason\nand the second line";
		await show(ready([run("a", { run: { state: "halted", reason } })]));
		const el = rowOf("a").querySelector(".rb-reason")!;
		expect(el.getAttribute("title")).toBe(reason);
		expect(el.textContent).toBe(reason);
	});

	it.each([
		[
			"two need you, one unwatched",
			[
				run("a", { run: { state: "halted" } }),
				run("b", { run: { state: "parked" } }),
				run("c", { run: { supervisor: null } }),
				run("d"),
				run("e"),
			],
			"5 runs in flight or waiting on you · 2 need you · 1 unwatched",
		],
		[
			"none need you",
			[run("a"), run("b")],
			"2 runs in flight or waiting on you · none need you",
		],
		[
			"a single run",
			[run("a", { run: { state: "halted" } })],
			"1 run in flight or waiting on you · 1 needs you",
		],
	])("summary line: %s", async (_name, rows, text) => {
		await show(ready(rows));
		expect(textOf(".rb-sum")).toBe(text);
	});

	it("an ended run is never unwatched", async () => {
		await show(
			ready([
				run("a", { run: { state: "done" } }),
				run("b", { run: { state: "done", startedBy: null } }),
			]),
		);
		expect(rowOf("a").textContent).toContain("ai-cortex · claude started it");
		expect(rowOf("b").textContent).toContain("–");
		expect(screen.queryByText("nobody is watching")).not.toBeInTheDocument();
		expect(textOf(".rb-sum")).not.toContain("unwatched");
	});
});

describe("RunsView opening a run", () => {
	it("click and Enter open the run", async () => {
		const state = ready([run("a"), run("b")]);
		const first = await show(state);
		expect(setView).toHaveBeenLastCalledWith({ visible: true, runId: null });
		fireEvent.click(rowOf("b"));
		expect(screen.getByTestId("run-view")).toBeInTheDocument();
		expect(setView).toHaveBeenLastCalledWith({ visible: true, runId: "b" });
		first.unmount();
		expect(setView).toHaveBeenLastCalledWith({ visible: false, runId: null });

		await show(state);
		expect(rowOf("a")).toHaveAttribute("tabindex", "0");
		expect(rowOf("a")).toHaveAttribute("role", "button");
		fireEvent.keyDown(rowOf("a"), { key: "Enter" });
		expect(screen.getByTestId("run-view")).toBeInTheDocument();
		expect(setView).toHaveBeenLastCalledWith({ visible: true, runId: "a" });
	});

	it("holds an initial run until the first state arrives", async () => {
		const { rerender } = await show({ kind: "loading" }, { initialRunId: "a" });
		expect(setView).toHaveBeenLastCalledWith({ visible: true, runId: null });
		rerender(view(ready([run("a")]), { initialRunId: "a" }));
		expect(screen.getByTestId("run-view")).toBeInTheDocument();
		expect(setView).toHaveBeenLastCalledWith({ visible: true, runId: "a" });
	});

	it.each<[string, AutoRunsState]>([
		["the run is not listed", ready([run("b")])],
		[
			"the read failed",
			{
				kind: "error",
				message: "boom",
				failedAt: NOW,
				sidebarRuns: [run("a")],
			},
		],
		[
			"the plugin is off",
			{ kind: "plugin", status: { state: "not-installed" } },
		],
	])("returns to the board when %s", async (_name, next) => {
		const { rerender } = await show(ready([run("a")]), { initialRunId: "a" });
		rerender(view(next, { initialRunId: "a" }));
		await act(async () => {});
		expect(screen.queryByTestId("run-view")).not.toBeInTheDocument();
		expect(setView).toHaveBeenLastCalledWith({ visible: true, runId: null });
		rerender(view(ready([run("a")]), { initialRunId: "a" }));
		expect(screen.queryByTestId("run-view")).not.toBeInTheDocument();
	});
});

describe("RunsView footer", () => {
	it("the footer shows the refresh age and names a differing root only", async () => {
		const { rerender } = await show(ready([], { readAt: NOW - 3000 }));
		expect(textOf(".idb-foot")).toBe("live from whisper · refreshed 3s ago");
		rerender(view(ready([], { readAt: NOW - 3000, shownRoot: "/other/root" })));
		expect(textOf(".idb-foot")).toBe(
			"live from whisper at /other/root · refreshed 3s ago",
		);
	});

	it("the footer leaves out an unknown count and shows zero", async () => {
		const first = await show(ready([]));
		expect(textOf(".idb-foot")).not.toContain("completed");
		first.unmount();

		completedRunCount.mockResolvedValue(0);
		await show(ready([]));
		expect(
			screen.getByText("0 workflow runs completed in the last 7 days"),
		).toBeInTheDocument();

		completedRunCount.mockResolvedValue(4);
		await act(() => vi.advanceTimersByTimeAsync(60_000));
		expect(
			screen.getByText("4 workflow runs completed in the last 7 days"),
		).toBeInTheDocument();
	});

	it.each<AutoRunsState>([
		{ kind: "error", message: "locked", failedAt: NOW, sidebarRuns: [] },
		{ kind: "too-old", version: "0.24.0" },
		{ kind: "plugin", status: { state: "installed-off", version: "1" } },
	])("the footer shows the count when the state is $kind", async (state) => {
		completedRunCount.mockResolvedValue(4);
		await show(state);
		expect(
			screen.getByText("4 workflow runs completed in the last 7 days"),
		).toBeInTheDocument();
	});

	it("the count is gone as soon as capture goes off, and read again when it goes on", async () => {
		completedRunCount.mockResolvedValue(4);
		await show(ready([]));
		expect(textOf(".idb-foot")).toContain("4 workflow runs completed");

		let answer: (count: number) => void = () => {};
		completedRunCount.mockReturnValueOnce(
			new Promise((resolve) => {
				answer = resolve;
			}),
		);
		await act(() => vi.advanceTimersByTimeAsync(60_000));
		await setCapture(false);
		expect(textOf(".idb-foot")).not.toContain("completed");
		await act(async () => answer(4));
		expect(textOf(".idb-foot")).not.toContain("completed");

		completedRunCount.mockResolvedValue(5);
		await setCapture(true);
		expect(textOf(".idb-foot")).toContain("5 workflow runs completed");
	});

	it("no count is read while capture is off", async () => {
		getStatus.mockResolvedValue({ captureOn: false, status: null });
		await show(ready([]));
		await act(() => vi.advanceTimersByTimeAsync(60_000));
		expect(completedRunCount).not.toHaveBeenCalled();
	});

	it("stops its timers when it unmounts", async () => {
		const { unmount } = await show(ready([]));
		unmount();
		expect(vi.getTimerCount()).toBe(0);
	});
});

describe("RunsView states", () => {
	it("loading", async () => {
		await show({ kind: "loading" });
		expect(screen.getByText("reading runs")).toHaveClass("ld");
	});

	it("no runs", async () => {
		await show(ready([]));
		expect(screen.getByText("No auto-runs in flight")).toBeInTheDocument();
		expect(
			screen.getByText(
				"Runs appear here when you start one with whisper, and stay until their worktree is removed.",
			),
		).toBeInTheDocument();
		expect(document.querySelector(".rb-sum")).toBeNull();
	});

	it("read failed shows whisper's message and no rows", async () => {
		await show({
			kind: "error",
			message: "The database is locked.",
			failedAt: NOW - 12_000,
			sidebarRuns: [run("a"), run("b")],
		});
		expect(
			screen.getByText("Can't read runs from whisper"),
		).toBeInTheDocument();
		expect(screen.getByText("The database is locked.")).toBeInTheDocument();
		expect(rowIds()).toEqual([]);
		expect(textOf(".idb-foot")).toBe("last read failed 12s ago · retrying");
		fireEvent.click(screen.getByRole("button", { name: "retry" }));
		expect(refresh).toHaveBeenCalledTimes(1);
	});

	it("needs a newer whisper", async () => {
		await show({ kind: "too-old", version: "0.24.0" });
		expect(
			screen.getByText("This view needs a newer whisper"),
		).toBeInTheDocument();
		expect(screen.getByText(/0\.24\.0/)).toBeInTheDocument();
		expect(
			screen.getByText(/The rest of the app is unaffected\./),
		).toBeInTheDocument();
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		expect(screen.queryByRole("status")).not.toBeInTheDocument();
	});

	it.each<[PluginRuntimeStatus, string, string]>([
		[{ state: "installed-off", version: "1" }, "off", "installed, off"],
		[{ state: "not-installed" }, "not installed", "not installed"],
		[
			{ state: "degraded", reason: "probe timed out" },
			"degraded",
			"degraded — probe timed out",
		],
		[
			{ state: "incompatible", found: "1", required: "2" },
			"incompatible",
			"incompatible — found 1, requires 2",
		],
		[
			{ state: "unsupported", reason: "not on Windows yet" },
			"unsupported",
			"not on Windows yet",
		],
	])("plugin status %o", async (status, word, label) => {
		const onOpenPlugins = vi.fn();
		const state: AutoRunsState = { kind: "plugin", status };
		const overlay = await show(state, { onOpenPlugins });
		expect(document.querySelector(".idb-state .h")!.textContent).toBe(
			`The whisper plugin is ${word}`,
		);
		expect(document.querySelector(".idb-state .p")!.textContent).toBe(label);
		fireEvent.click(screen.getByRole("button", { name: "open plugins" }));
		expect(onOpenPlugins).toHaveBeenCalledTimes(1);
		overlay.unmount();

		await show(state, { host: "window", onOpenPlugins });
		expect(screen.queryByRole("button")).not.toBeInTheDocument();
	});
});
