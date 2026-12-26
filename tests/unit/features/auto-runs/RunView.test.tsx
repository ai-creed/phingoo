// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
	AutoRunAgentView,
	AutoRunDetail,
	AutoRunDetailEvent,
	AutoRunPeekEvent,
	AutoRunRow,
	AutoRunsState,
} from "../../../../shared/contracts/auto-runs.js";
import { RunsView } from "../../../../src/features/auto-runs/components/RunsView.js";
import { InsightsOverlay } from "../../../../src/features/insights/InsightsOverlay.js";
import { PluginsPanelDialog } from "../../../../src/features/plugins/components/PluginsPanelDialog.js";
import { makeRow } from "../../plugins/helpers/make-auto-run-json.js";

vi.mock("xterm", () => import("./fake-xterm.js"));

const NOW = Date.parse("2026-12-09T20:00:00.000Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const SECOND = 1000;
const MINUTE = 60 * SECOND;

const calls: string[] = [];
const setView = vi.fn(async (view: { runId: string | null }) => {
	calls.push(`setView ${view.runId}`);
});
const retryRun = vi.fn().mockResolvedValue(undefined);
const jump = vi.fn().mockResolvedValue(undefined);
const listeners = new Set<(event: AutoRunDetailEvent) => void>();
const peekListeners = new Set<(event: AutoRunPeekEvent) => void>();
let listState: AutoRunsState;
let pushState: (state: AutoRunsState) => void;

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(NOW);
	calls.length = 0;
	setView.mockClear();
	retryRun.mockClear();
	jump.mockClear();
	listeners.clear();
	peekListeners.clear();
	const no = vi.fn().mockResolvedValue({ ok: false, reason: "disabled" });
	(window as unknown as { phingoo: unknown }).phingoo = {
		autoRuns: {
			getState: vi.fn(async () => listState),
			onState: (cb: (state: AutoRunsState) => void) => {
				pushState = cb;
				return () => {};
			},
			refresh: vi.fn().mockResolvedValue(undefined),
			setView,
			retryRun,
			jump,
			onRunDetail: (cb: (event: AutoRunDetailEvent) => void) => {
				calls.push("onRunDetail");
				listeners.add(cb);
				return () => listeners.delete(cb);
			},
			onPeek: (cb: (event: AutoRunPeekEvent) => void) => {
				peekListeners.add(cb);
				return () => peekListeners.delete(cb);
			},
		},
		insights: {
			coverageAnchors: no,
			queryAppTimeSeries: no,
			query: no,
			completedRunCount: vi.fn().mockResolvedValue(null),
		},
		usage: { queryRange: no },
		plugins: {
			list: async () => [],
			reprobe: async () => {},
			agentClis: async () => null,
			onStateChanged: () => () => {},
			onSamanthaHealth: () => () => {},
		},
	};
});

afterEach(() => {
	vi.useRealTimers();
});

const run = (over: Parameters<typeof makeRow>[0] = {}) =>
	makeRow({ ...over, run: { id: "a", ...over.run } });

function ready(runs: AutoRunRow[]): AutoRunsState {
	return { kind: "ready", runs, readAt: NOW, shownRoot: null };
}

const agent = (
	name: string,
	over: Partial<AutoRunAgentView> = {},
): AutoRunAgentView => ({
	agent: name,
	role: name === "claude" ? "implementer" : "reviewer",
	alive: true,
	exitedAt: null,
	lastEntryAt: ago(2 * MINUTE),
	lastOutputAt: ago(2 * MINUTE),
	lastMessages: [],
	screen: { cols: 120, rows: 40 },
	peek: "attached",
	...over,
});

const phase = (
	name: string | null,
	startedAt: string | null,
	endedAt: string | null,
): AutoRunDetail["phases"][number] => ({
	name,
	startedAt,
	endedAt,
	outcome: null,
	turns: [],
});

const detailOf = (
	row: AutoRunRow,
	over: Partial<AutoRunDetail> = {},
): AutoRunDetail => ({
	run: row.run,
	agents: [agent("claude"), agent("codex")],
	phases: [phase("plan-execution", ago(90 * MINUTE), null)],
	history: [],
	...over,
});

function send(event: AutoRunDetailEvent) {
	act(() => {
		for (const listener of listeners) listener(event);
	});
}

const sendDetail = (
	detail: AutoRunDetail,
	over: { runId?: string; readAt?: number } = {},
) =>
	send({
		runId: over.runId ?? detail.run.id,
		ok: true,
		readAt: over.readAt ?? Date.now(),
		detail,
	});

const sendFailure = (message = "boom", runId = "a") =>
	send({ runId, ok: false, failedAt: Date.now(), message });

const view = (state: AutoRunsState, initialRunId: string | null = "a") => (
	<RunsView host="overlay" state={state} initialRunId={initialRunId} />
);

async function open(row: AutoRunRow) {
	const rendered = render(view(ready([row])));
	await act(async () => {});
	return rendered;
}

const one = (selector: string) => document.querySelector(selector);
const all = (selector: string) => [...document.querySelectorAll(selector)];
const textOf = (selector: string) => one(selector)?.textContent ?? null;
const runView = () => screen.queryByTestId("run-view");
const back = () => screen.getByRole("button", { name: "‹ runs" });
const jumpButton = () => one(".rv-top .idb-act") as HTMLButtonElement;
const fact = (label: string) =>
	all(".rv-fact").find((el) => el.querySelector(".k")!.textContent === label)!;
const factValue = (label: string) =>
	fact(label).querySelector(".v")!.textContent;
const factSub = (label: string) =>
	fact(label).querySelector(".s")?.textContent ?? null;
const pane = (name: string) =>
	all(".rv-agent").find(
		(el) => el.querySelector(`.ag--${name}`) !== null,
	) as HTMLElement;

describe("RunView", () => {
	it("header and facts show at once and the rest is reading", async () => {
		await open(
			run({
				run: {
					name: "board-work",
					createdAt: ago(100 * MINUTE),
					lastEntryAt: ago(2 * MINUTE),
				},
				workspace: {
					workspaceId: "ws-1",
					name: "desmondos",
					worktreeId: "wt-1",
				},
			}),
		);
		expect(textOf(".rv-name")).toBe("board-work");
		expect(textOf(".rv-meta")).toBe(
			"desmondos · SDD · feat/project-alias · running 1h 40m",
		);
		expect(textOf(".rv-top .hw")).toBe("working· 2m ago");
		expect(jumpButton().textContent).toBe("go to ai-cortex · claude");
		expect(all(".rv-fact .k").map((el) => el.textContent)).toEqual([
			"where it is",
			"whose turn",
			"watched by",
			"resumes",
		]);
		for (const area of [".rv-phases", ".rv-agents", ".rv-tl", ".rv-hist"]) {
			expect(one(`${area} .ld`)).not.toBeNull();
		}
	});

	it("an open run starts no timer beside the board's", async () => {
		const row = run();
		const board = render(view(ready([row]), null));
		await act(async () => {});
		const timers = vi.getTimerCount();
		board.unmount();
		await open(row);
		sendDetail(detailOf(row));
		expect(one(".rv-hist-list")).not.toBeNull();
		// The peek screens draw on timers of their own, which run once.
		await act(() => vi.advanceTimersByTimeAsync(1_000));
		expect(vi.getTimerCount()).toBe(timers);
	});

	it("subscribes before it asks for the run, so no event is missed", async () => {
		render(<StrictMode>{view(ready([run()]))}</StrictMode>);
		await act(async () => {});
		expect(calls.indexOf("onRunDetail")).toBeLessThan(
			calls.indexOf("setView a"),
		);
		expect(listeners.size).toBe(1);
	});

	it("ignores the detail of another run", async () => {
		const row = run();
		await open(row);
		sendDetail(detailOf(row), { runId: "b" });
		sendFailure("boom", "b");
		expect(one(".rv-agent")).toBeNull();
		expect(one(".rv-tl .ld")).not.toBeNull();
		expect(one(".rv-tl .ld-err")).toBeNull();
	});

	it("an unknown long state is shown as it is", async () => {
		const state = "waiting_on_something_whisper_added_much_later";
		await open(run({ run: { state } }));
		expect(one(".rv-top .hw")).toHaveClass("hw--unknown");
		expect(textOf(".rv-top .hw")).toContain(state);
	});

	it("the jump button follows the row", async () => {
		const row = run({ jump: { step: 2, label: "go to x (started it)" } });
		const { rerender } = await open(row);
		expect(jumpButton().textContent).toBe("go to x (started it)");
		fireEvent.click(jumpButton());
		expect(jump).toHaveBeenCalledExactlyOnceWith("a");

		rerender(view(ready([{ ...row, jump: null }])));
		expect(jumpButton().textContent).toBe("no session to go to");
		expect(jumpButton()).toBeDisabled();
	});

	it("the four facts", async () => {
		const row = run({
			run: {
				judgementResumes: 2,
				maxJudgementResumes: 2,
				operatorResumes: 1,
				restarts: 3,
			},
		});
		const { rerender } = await open(row);
		sendDetail(detailOf(row));
		expect(factValue("where it is")).toBe("plan execution · task 61 of 66");
		expect(factValue("whose turn")).toBe("claude");
		expect(factValue("watched by")).toBe("ai-cortex · claude");
		expect(factSub("watched by")).toBe("waiting on this run now");
		expect(factValue("resumes")).toBe("2 of 2 by the supervisor");
		expect(factSub("resumes")).toBe("1 by you · 3 restarts");
		expect(textOf("[data-testid=run-view]")).not.toContain("%");

		rerender(view(ready([run({ run: { supervisor: null, turn: null } })])));
		expect(factValue("whose turn")).toBe("no open turn");
		expect(factValue("watched by")).toBe("nobody");
		expect(fact("watched by").querySelector(".unwatched")).not.toBeNull();
		expect(factSub("watched by")).toBe("no session is waiting on this run");

		rerender(view(ready([run({ run: { state: "done" } })])));
		expect(factValue("watched by")).toBe("ai-cortex · claude started it");
		expect(factSub("watched by")).toBeNull();

		rerender(view(ready([run({ run: { state: "done", startedBy: null } })])));
		expect(factValue("watched by")).toBe("–");
	});

	it.each([
		["1 of 2 without current", 1, 2, null, [1, 0, 1]],
		["60 of 66 on task 61", 60, 66, "61", [60, 1, 5]],
		["all done with a current", 3, 3, "3b", [3, 0, 0]],
		["more done than total", 5, 3, "3", [3, 0, 0]],
	])("cells: %s", async (_name, done, total, current, counts) => {
		await open(run({ run: { progress: { done, total, current } } }));
		const cells = all(".rv-cells i");
		expect([
			cells.filter((c) => c.className === "d").length,
			cells.filter((c) => c.className === "n").length,
			cells.filter((c) => c.className === "").length,
		]).toEqual(counts);
	});

	it.each([null, { done: 0, total: 0, current: null }])(
		"draws no cells for progress %o",
		async (progress) => {
			await open(run({ run: { progress } }));
			expect(one(".rv-cells")).toBeNull();
		},
	);

	it.each<[string, Parameters<typeof run>[0], string | null]>([
		[
			"halted with a reason",
			{
				run: {
					state: "halted",
					reason: "review loop",
					stateSince: ago(9 * MINUTE),
				},
			},
			"Halted 9m ago. review loop",
		],
		[
			"halted without one",
			{ run: { state: "halted", stateSince: null } },
			"Halted. whisper gives no reason.",
		],
		["working", {}, null],
		["starting", { run: { state: "starting" } }, null],
	])(
		"the banner shows the reason, else the fixed sentence: %s",
		async (...c) => {
			const [, over, text] = c;
			await open(run(over));
			expect(textOf(".rv-banner")).toBe(text);
		},
	);

	it("a quiet run never shows the other agent's time", async () => {
		const since = ago(30 * MINUTE);
		const row = run({
			run: {
				quiet: true,
				lastEntryAt: ago(MINUTE),
				turn: { agent: "claude", role: "implementer", round: 1, since },
			},
		});
		await open(row);
		expect(textOf(".rv-top .hw")).toBe("quiet");
		expect(textOf(".rv-banner")).toBe(
			"Quiet. claude holds the turn, and whisper reports it as quiet.",
		);

		sendDetail(
			detailOf(row, {
				agents: [
					agent("claude", { lastEntryAt: ago(20 * MINUTE) }),
					agent("codex", { lastEntryAt: ago(MINUTE) }),
				],
			}),
		);
		expect(textOf(".rv-top .hw")).toBe("quiet· 20m ago");
		expect(textOf(".rv-banner")).toBe(
			"Quiet for 20m. claude holds the turn and has shown no activity for 20m.",
		);

		sendFailure();
		expect(textOf(".rv-top .hw")).toBe("quiet");
		expect(textOf(".rv-banner")).toContain("whisper reports it as quiet");
	});

	it("the strip shows only returned phases, oldest first", async () => {
		const row = run();
		await open(row);
		sendDetail(
			detailOf(row, {
				phases: [
					phase("code-review", ago(5 * MINUTE), null),
					phase("plan-execution", ago(65 * MINUTE), ago(5 * MINUTE)),
					phase(null, null, ago(65 * MINUTE)),
				],
			}),
		);
		expect(all(".rv-phase").map((el) => el.textContent)).toEqual([
			"✓ before the first phase",
			"✓ plan execution 1h",
			"▸ code review 5m",
		]);
		expect(all(".rv-phase").map((el) => el.className)).toEqual([
			"rv-phase done",
			"rv-phase done",
			"rv-phase now",
		]);
	});

	it("a failed setup has no agent panes", async () => {
		const row = run({ run: { state: "setup_failed" } });
		await open(row);
		expect(one(".rv-agents")).toBeNull();
		sendDetail(detailOf(row));
		expect(one(".rv-agents")).toBeNull();
	});
});

describe("RunView agent pane", () => {
	async function panes(
		agents: AutoRunAgentView[],
		over: Parameters<typeof run>[0] = {},
	) {
		const row = run(over);
		await open(row);
		sendDetail(detailOf(row, { agents }));
	}

	it("the holder has the health word and the its-turn tag", async () => {
		await panes([agent("codex"), agent("claude")]);
		expect(all(".rv-agent .rv-role").map((el) => el.textContent)).toEqual([
			"implementer",
			"reviewer",
		]);
		const holder = pane("claude");
		expect(holder).toHaveClass("turn");
		expect(holder.querySelector(".rv-turn")!.textContent).toBe("its turn");
		expect(holder.querySelector(".hw")!.textContent).toBe(
			"working· last acted 2m ago",
		);
	});

	it("the other agent waits for its turn", async () => {
		await panes([agent("claude"), agent("codex")]);
		const other = pane("codex");
		expect(other).not.toHaveClass("turn");
		expect(other.querySelector(".rv-turn")).toBeNull();
		expect(other.querySelector(".rv-state")!.textContent).toBe(
			"waiting for its turn· last acted 2m ago",
		);
	});

	it("an agent that is not alive has ended its session", async () => {
		await panes([
			agent("claude", { alive: false, peek: "ended" }),
			agent("codex"),
		]);
		expect(pane("claude").querySelector(".rv-state")!.textContent).toBe(
			"session ended· last acted 2m ago",
		);
	});

	it("an agent with no lastEntryAt has no last-acted text", async () => {
		await panes([agent("claude", { lastEntryAt: null }), agent("codex")]);
		expect(pane("claude").querySelector(".rv-state")!.textContent).toBe(
			"working",
		);
		expect(pane("claude").textContent).not.toContain("last acted");
	});

	it("shows the newest two messages with their times", async () => {
		const said = (minutes: number, text: string) => ({
			at: ago(minutes * MINUTE),
			text,
		});
		await panes([
			agent("claude", {
				lastMessages: [said(1, "newest"), said(2, "middle"), said(3, "oldest")],
			}),
			agent("codex"),
		]);
		const lines = [...pane("claude").querySelectorAll(".rv-said > div")];
		expect(lines.map((el) => el.querySelector(".x")!.textContent)).toEqual([
			"newest",
			"middle",
		]);
		expect(lines[0].querySelector(".t")!.textContent).toMatch(/\d\d:\d\d$/);
	});
});

describe("RunView reads", () => {
	it("a failed first show keeps the header and offers retry", async () => {
		await open(run());
		sendFailure("The database is locked.");
		expect(textOf(".rv-name")).toBe("project-alias");
		expect(all(".rv-fact")).toHaveLength(4);
		expect(textOf(".rv-tl .ld-err")).toContain(
			"Could not read this run's timeline.",
		);
		expect(textOf(".rv-tl .ld-err")).toContain("The database is locked.");
		expect(textOf(".rv-hist-list")).toBe("Not loaded.");
		expect(one(".rv-agent")).toBeNull();
		expect(one(".ld")).toBeNull();
		expect(one(".rv-stale")).toBeNull();

		fireEvent.click(screen.getByRole("button", { name: "retry" }));
		expect(retryRun).toHaveBeenCalledExactlyOnceWith("a");
		expect(textOf(".rv-tl .ld")).toBe("reading the timeline");
		expect(one(".ld-err")).toBeNull();
	});

	it("a failed refresh keeps the content and warns until the next success", async () => {
		const row = run();
		await open(row);
		sendDetail(detailOf(row), { readAt: NOW - 2 * SECOND });
		act(() => vi.advanceTimersByTime(10 * SECOND));
		sendFailure();
		expect(all(".rv-agent")).toHaveLength(2);
		expect(all(".rv-phase")).toHaveLength(1);
		expect(one(".ld-err")).toBeNull();
		expect(textOf(".rv-stale")).toBe("can't refresh · last read 12s ago");
		act(() => vi.advanceTimersByTime(SECOND));
		expect(textOf(".rv-stale")).toBe("can't refresh · last read 13s ago");
		sendDetail(detailOf(row));
		expect(one(".rv-stale")).toBeNull();
	});
});

describe("RunView leaving", () => {
	const GONE = "That run is no longer listed.";

	it("a run that leaves the list returns to the board with a line", async () => {
		const other = run({ run: { id: "b" } });
		const { rerender } = await open(run());
		expect(screen.queryByText(GONE)).toBeNull();
		rerender(view(ready([other])));
		expect(runView()).toBeNull();
		expect(screen.getByText(GONE)).toBeInTheDocument();

		fireEvent.click(one('[data-run-id="b"]')!);
		fireEvent.click(back());
		expect(screen.queryByText(GONE)).toBeNull();
	});

	it("the line goes when the run is listed again", async () => {
		const { rerender } = await open(run());
		rerender(view(ready([])));
		expect(screen.getByText(GONE)).toBeInTheDocument();
		rerender(view(ready([run()])));
		rerender(view(ready([])));
		expect(screen.queryByText(GONE)).toBeNull();
	});

	it.each<[string, AutoRunsState, string]>([
		[
			"a failed list read returns to the board's error state",
			{ kind: "error", message: "boom", failedAt: NOW, sidebarRuns: [] },
			"Can't read runs from whisper",
		],
		[
			"the plugin going off returns to its state",
			{ kind: "plugin", status: { state: "not-installed" } },
			"The whisper plugin is not installed",
		],
		[
			"an older whisper returns to its state",
			{ kind: "too-old", version: "0.24.0" },
			"This view needs a newer whisper",
		],
	])("%s", async (_name, next, heading) => {
		const { rerender } = await open(run());
		rerender(view(next));
		expect(runView()).toBeNull();
		expect(screen.getByText(heading)).toBeInTheDocument();
		expect(screen.queryByText(GONE)).toBeNull();
		expect(setView).toHaveBeenLastCalledWith({ visible: true, runId: null });
	});

	it("an initial run waits for the first state", async () => {
		const first = render(view({ kind: "loading" }));
		await act(async () => {});
		expect(screen.getByText("reading runs")).toBeInTheDocument();
		expect(one(".rb")).toBeNull();
		first.rerender(view(ready([run()])));
		expect(runView()).toBeInTheDocument();
		first.unmount();

		const second = render(view({ kind: "loading" }));
		second.rerender(view(ready([run({ run: { id: "b" } })])));
		expect(runView()).toBeNull();
		expect(screen.getByText(GONE)).toBeInTheDocument();
	});
});

describe("RunView keyboard and focus", () => {
	const onClose = vi.fn();
	const escape = () =>
		fireEvent.keyDown(document.activeElement!, { key: "Escape" });
	const rowEl = () => one('[data-run-id="a"]') as HTMLElement;
	const runsTab = () => screen.getByRole("button", { name: /^runs/ });
	const overlayRoot = () => one(".insights-overlay") as HTMLElement;

	// The overlay beside the real plugins dialog, as App draws them.
	function Shell({ runId }: { runId: string | null }) {
		const [pluginsOpen, setPluginsOpen] = useState(false);
		return (
			<>
				<InsightsOverlay
					mainColRef={{ current: null }}
					workspaces={[]}
					initialView={{ view: "runs", runId }}
					onClose={onClose}
					onDetach={() => {}}
					onOpenSettings={() => {}}
					onOpenPlugins={() => setPluginsOpen(true)}
				/>
				<PluginsPanelDialog
					open={pluginsOpen}
					onOpenChange={setPluginsOpen}
					onInstall={() => {}}
					onConfigure={() => {}}
				/>
			</>
		);
	}

	const second = () => run({ run: { id: "b" } });

	async function overlay(runId: string | null, state?: AutoRunsState) {
		listState = state ?? ready([run(), second()]);
		onClose.mockClear();
		render(<Shell runId={runId} />);
		await act(async () => {});
	}

	// The view moves a lost focus once the change to the page is complete.
	const settle = () => act(async () => {});
	const push = (state: AutoRunsState) => act(async () => pushState(state));
	const FAILED: AutoRunsState = {
		kind: "error",
		message: "boom",
		failedAt: NOW,
		sidebarRuns: [],
	};

	function clickRow() {
		rowEl().focus();
		fireEvent.click(rowEl());
	}

	it("opening focuses the back control", async () => {
		await overlay("a");
		expect(document.activeElement).toBe(back());
	});

	const ways: [string, () => void][] = [
		["the back control", () => fireEvent.click(back())],
		[
			"the runs tab",
			() => {
				runsTab().focus();
				fireEvent.click(runsTab());
			},
		],
		["Escape", escape],
		[
			"Escape on the overlay root",
			() => {
				overlayRoot().focus();
				escape();
			},
		],
	];

	describe.each(["a row click", "an initial run"])("after %s", (how) => {
		it.each(ways)("%s returns to the board", async (_name, leave) => {
			await overlay(how === "a row click" ? null : "a");
			if (how === "a row click") clickRow();
			expect(document.activeElement).toBe(back());

			act(leave);
			expect(runView()).toBeNull();
			expect(onClose).not.toHaveBeenCalled();
			expect(document.activeElement).toBe(rowEl());

			escape();
			expect(onClose).toHaveBeenCalledOnce();
		});
	});

	it("Escape outside the overlay leaves the run open", async () => {
		await overlay("a");
		fireEvent.keyDown(document.body, { key: "Escape" });
		expect(runView()).toBeInTheDocument();
		expect(onClose).not.toHaveBeenCalled();
	});

	it("keeps the focus inside the overlay when the run goes away", async () => {
		await overlay("a");
		await push(ready([]));
		expect(runView()).toBeNull();
		expect(overlayRoot().contains(document.activeElement)).toBe(true);
		escape();
		expect(onClose).toHaveBeenCalledOnce();
	});

	const retry = () => screen.getByRole("button", { name: "retry" });

	it("Escape still returns to the board after retry is pressed", async () => {
		await overlay("a");
		sendFailure();
		retry().focus();
		fireEvent.click(retry());
		await settle();
		expect(document.activeElement).toBe(back());
		escape();
		expect(runView()).toBeNull();
		expect(onClose).not.toHaveBeenCalled();
	});

	it("moves the focus to the back control when a read takes retry away", async () => {
		await overlay("a");
		sendFailure();
		retry().focus();
		sendDetail(detailOf(run()));
		await settle();
		expect(document.activeElement).toBe(back());
	});

	it("leaves the focus where it is when retry goes away without it", async () => {
		await overlay("a");
		sendFailure();
		runsTab().focus();
		sendDetail(detailOf(run()));
		await settle();
		expect(document.activeElement).toBe(runsTab());
	});

	it("Escape still closes the overlay after the board's retry goes away", async () => {
		await overlay(null);
		await push(FAILED);
		retry().focus();
		await push(ready([run()]));
		expect(overlayRoot().contains(document.activeElement)).toBe(true);
		escape();
		expect(onClose).toHaveBeenCalledOnce();
	});

	it("leaves the focus where it is when the board's retry goes away without it", async () => {
		await overlay(null);
		await push(FAILED);
		runsTab().focus();
		await push(ready([run()]));
		expect(document.activeElement).toBe(runsTab());
	});

	describe("a peek that goes away", () => {
		const peekRegion = () =>
			pane("claude").querySelector<HTMLElement>(".rv-peek[tabindex]");

		function sendPeek(kind: "reset" | "unavailable") {
			const of = { runId: "a", agent: "claude" };
			act(() => {
				for (const listener of peekListeners) {
					listener(
						kind === "reset"
							? { ...of, kind, bytes: new Uint8Array(), at: NOW }
							: { ...of, kind },
					);
				}
			});
		}

		const losses: [string, () => void][] = [
			[
				"the session ends",
				() =>
					sendDetail(
						detailOf(run(), {
							agents: [
								agent("claude", { alive: false, peek: "ended" }),
								agent("codex"),
							],
						}),
					),
			],
			["the log is lost", () => sendPeek("unavailable")],
			[
				"the agent leaves the run",
				() => sendDetail(detailOf(run(), { agents: [agent("codex")] })),
			],
			[
				"the run turns out to have failed its setup",
				() =>
					act(() =>
						pushState(ready([run({ run: { state: "setup_failed" } })])),
					),
			],
		];

		async function opened() {
			await overlay("a");
			sendDetail(detailOf(run()));
		}

		it.each(losses)("keeps Escape working when %s", async (_name, lose) => {
			await opened();
			peekRegion()!.focus();
			expect(document.activeElement).toBe(peekRegion());

			lose();
			await settle();
			expect(document.activeElement).toBe(back());
			escape();
			expect(runView()).toBeNull();
			expect(onClose).not.toHaveBeenCalled();
		});

		it.each(losses)(
			"leaves the focus that is elsewhere when %s",
			async (_name, lose) => {
				await opened();
				runsTab().focus();
				lose();
				await settle();
				expect(document.activeElement).toBe(runsTab());
			},
		);

		it("moves no focus when the widget comes back", async () => {
			await opened();
			peekRegion()!.focus();
			sendPeek("reset");
			await settle();
			expect(document.activeElement).toBe(peekRegion());

			sendPeek("unavailable");
			expect(peekRegion()).toBeNull();
			runsTab().focus();
			sendPeek("reset");
			await settle();
			expect(peekRegion()).not.toBeNull();
			expect(document.activeElement).toBe(runsTab());
		});
	});

	describe("a control that goes away", () => {
		const halted = () => run({ run: { state: "halted" } });

		afterEach(() => vi.restoreAllMocks());

		function expectEscapeCloses() {
			expect(overlayRoot().contains(document.activeElement)).toBe(true);
			escape();
			expect(onClose).toHaveBeenCalledOnce();
		}

		it("a focused row keeps the focus when its run changes group", async () => {
			await overlay(null);
			rowEl().focus();
			const focus = vi.spyOn(HTMLElement.prototype, "focus");
			await push(ready([halted(), second()]));
			expect(rowEl().closest(".rb-section")).toHaveTextContent(/^needs you/);
			expect(document.activeElement).toBe(rowEl());
			// The reader may have scrolled away from the row.
			expect(focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });

			await push(ready([run(), second()]));
			expect(document.activeElement).toBe(rowEl());
			expectEscapeCloses();
		});

		it("Escape closes the overlay after a failed read took the focused row", async () => {
			await overlay(null);
			rowEl().focus();
			await push(FAILED);
			expect(rowEl()).toBeNull();
			expectEscapeCloses();
		});

		it("Escape closes the overlay after the focused row's run left the list", async () => {
			await overlay(null);
			rowEl().focus();
			await push(ready([second()]));
			expect(rowEl()).toBeNull();
			expectEscapeCloses();
		});

		describe("behind the plugins dialog", () => {
			const openPlugins = () =>
				screen.getByRole("button", { name: "open plugins" });
			const dialog = () => screen.queryByTestId("plugins-panel-dialog");

			async function openDialog() {
				await overlay(null, {
					kind: "plugin",
					status: { state: "installed-off", version: "1" },
				});
				openPlugins().focus();
				await act(async () => fireEvent.click(openPlugins()));
				expect(dialog()!.contains(document.activeElement)).toBe(true);
			}

			async function closeDialog() {
				await act(async () => escape());
				// Radix hands the focus on in a timer of its own.
				await act(() => vi.advanceTimersByTimeAsync(1));
				expect(dialog()).toBeNull();
				expect(onClose).not.toHaveBeenCalled();
			}

			it("Escape closes the overlay once whisper was switched on there", async () => {
				await openDialog();
				await push({ kind: "loading" });
				await push(ready([run()]));
				expect(dialog()!.contains(document.activeElement)).toBe(true);
				await closeDialog();
				expectEscapeCloses();
			});

			it("the focus returns to the button that is still there", async () => {
				await openDialog();
				await closeDialog();
				expect(document.activeElement).toBe(openPlugins());
			});

			it("leaves the focus to the dialog for as long as it is open", async () => {
				await openDialog();
				(document.activeElement as HTMLElement).blur();
				const focus = vi.spyOn(HTMLElement.prototype, "focus");
				await push(ready([run()]));
				expect(focus).not.toHaveBeenCalled();
			});
		});

		it("the back control takes the focus from a jump button that is disabled", async () => {
			await overlay("a");
			jumpButton().focus();
			await push(ready([run({ jump: null }), second()]));
			expect(jumpButton()).toBeDisabled();
			expect(document.activeElement).toBe(back());
			escape();
			expect(runView()).toBeNull();
			expect(onClose).not.toHaveBeenCalled();
		});

		it("the back control takes the focus when the first real phase replaces a focused row", async () => {
			const phaseRow = () => one(".tlp > .tl-hd") as HTMLElement;
			await overlay("a");
			sendDetail(detailOf(run(), { phases: [phase(null, null, null)] }));
			expect(phaseRow()).toHaveTextContent("before the first phase");
			phaseRow().focus();

			sendDetail(
				detailOf(run(), { phases: [phase("plan-writing", ago(0), null)] }),
			);
			await settle();
			expect(phaseRow()).toHaveTextContent("plan writing");
			expect(document.activeElement).toBe(back());
			escape();
			expect(runView()).toBeNull();
			expect(onClose).not.toHaveBeenCalled();
		});

		describe("leaves a focus outside the view alone", () => {
			let terminal: HTMLTextAreaElement;
			beforeEach(() => {
				terminal = document.body.appendChild(
					document.createElement("textarea"),
				);
			});
			afterEach(() => terminal.remove());

			it("in a terminal, and when that terminal goes away", async () => {
				await overlay(null);
				rowEl().focus();
				terminal.focus();
				await push(ready([halted(), second()]));
				expect(document.activeElement).toBe(terminal);
				terminal.remove();
				await push(ready([run(), second()]));
				expect(document.activeElement).toBe(document.body);
			});

			it("after a click on something that takes no focus", async () => {
				await overlay(null);
				rowEl().focus();
				// What the browser does on such a click.
				await act(async () => rowEl().blur());
				await push(ready([halted(), second()]));
				expect(document.activeElement).toBe(document.body);
			});
		});
	});

	it("in the detached window Escape returns from a run and does nothing on the board", async () => {
		render(<RunsView host="window" state={ready([run()])} initialRunId="a" />);
		await act(async () => {});
		const first = fireEvent.keyDown(document.body, { key: "Escape" });
		expect(first).toBe(false);
		expect(runView()).toBeNull();
		expect(document.activeElement).toBe(rowEl());
		expect(fireEvent.keyDown(rowEl(), { key: "Escape" })).toBe(true);
	});
});
