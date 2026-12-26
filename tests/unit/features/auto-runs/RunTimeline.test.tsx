// @vitest-environment jsdom
// Must stay ahead of anything that loads xterm.
import "../../terminals/helpers/canvas-stub.js";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
	AutoRunDetail,
	AutoRunDetailEvent,
	AutoRunRow,
} from "../../../../shared/contracts/auto-runs.js";
import { RunTimeline } from "../../../../src/features/auto-runs/components/RunTimeline.js";
import { InsightsOverlay } from "../../../../src/features/insights/InsightsOverlay.js";
import { makeRow } from "../../plugins/helpers/make-auto-run-json.js";
import { failed, fakeWhisper } from "./fake-whisper.js";

const NOW = new Date(2026, 11, 9, 20, 0).getTime();
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

type Turn = AutoRunDetail["phases"][number]["turns"][number];
type Phase = AutoRunDetail["phases"][number];

let whisper: ReturnType<typeof fakeWhisper>;
let row: AutoRunRow;

const turn = (id: string, over: Partial<Turn> = {}): Turn => ({
	id,
	agent: "claude",
	role: "implementer",
	round: 1,
	startedAt: ago(30),
	endedAt: ago(10),
	entryCount: 1,
	summary: `summary of ${id}`,
	...over,
});

const phase = (
	name: string,
	turns: Turn[],
	over: Partial<Phase> = {},
): Phase => ({
	name,
	startedAt: ago(90),
	endedAt: ago(30),
	outcome: null,
	turns,
	...over,
});

const threePhases = (): Phase[] => [
	phase(
		"code-review",
		[turn("a2", { endedAt: null }), turn("a1", { agent: "codex" })],
		{ startedAt: ago(30), endedAt: null },
	),
	phase("plan-execution", [turn("b2"), turn("b1")], {
		startedAt: ago(60),
		endedAt: ago(30),
	}),
	phase("plan-writing", [turn("c2"), turn("c1")], {
		startedAt: ago(90),
		endedAt: ago(60),
	}),
];

const detailOf = (
	phases: Phase[] = threePhases(),
	state = "running",
): AutoRunDetail => ({
	run: { ...row.run, state },
	agents: [],
	phases,
	history: [],
});

beforeEach(() => {
	whisper = fakeWhisper();
	row = makeRow({ run: { id: "a" } });
	(window as unknown as { phingoo: unknown }).phingoo = {
		autoRuns: { readTurn: whisper.read },
	};
});

const flush = () => act(async () => {});

async function mount(detail = detailOf()) {
	const view = (next: AutoRunDetail) => (
		<RunTimeline row={row} detail={next} now={NOW} />
	);
	const rendered = render(view(detail));
	await flush();
	return {
		...rendered,
		async show(next: AutoRunDetail) {
			rendered.rerender(view(next));
			await flush();
		},
	};
}

async function click(el: Element) {
	fireEvent.click(el);
	await flush();
}

const all = (selector: string) => [...document.querySelectorAll(selector)];
const phaseHeads = () => all(".tlp > .tl-hd") as HTMLButtonElement[];
const phaseHead = (name: string) =>
	phaseHeads().find((el) => el.querySelector(".nm")!.textContent === name)!;
const turnEl = (id: string) =>
	all(".tlt").find((el) => el.getAttribute("data-turn") === id) as HTMLElement;
const turnHead = (id: string) =>
	turnEl(id).querySelector(".tl-hd") as HTMLButtonElement;
const lines = (id: string) => [
	...turnEl(id).querySelectorAll(".tle:not(.more, .err)"),
];
const texts = (id: string) =>
	lines(id).map((el) => el.querySelector(".x")!.textContent);
const openTurns = () =>
	all(".tlt:not(.closed)").map((el) => el.getAttribute("data-turn"));
const openPhases = () =>
	all(".tlp:not(.closed) > .tl-hd .nm").map((el) => el.textContent);
const status = () => document.querySelector(".rv-tl-status")!.textContent;
const button = (name: string) => screen.getByRole("button", { name });
const EARLIER = "show earlier entries of this turn";

describe("RunTimeline rows", () => {
	it("opens only the current phase and its newest turn, and each row toggles", async () => {
		await mount();
		expect(all(".tlp > .tl-hd .nm").map((el) => el.textContent)).toEqual([
			"code review",
			"plan execution",
			"plan writing",
		]);
		expect(openPhases()).toEqual(["code review"]);
		expect(openTurns()).toEqual(["a2"]);
		expect(all(".tlt").map((el) => el.getAttribute("data-turn"))).toEqual([
			"a2",
			"a1",
		]);
		expect(whisper.read).toHaveBeenCalledTimes(1);
		expect(phaseHead("code review")).toHaveAttribute("aria-expanded", "true");
		expect(turnHead("a2")).toHaveAttribute("aria-expanded", "true");
		expect(turnHead("a1")).toHaveAttribute("aria-expanded", "false");

		for (const head of [
			() => phaseHead("plan writing"),
			() => turnHead("a1"),
		]) {
			const before = head().getAttribute("aria-expanded");
			await click(head());
			expect(head().getAttribute("aria-expanded")).not.toBe(before);
			await click(head());
			expect(head().getAttribute("aria-expanded")).toBe(before);
		}
		await click(phaseHead("plan writing"));
		expect(openTurns()).toEqual(["a2"]);
	});

	it("keeps open and closed rows across a refresh", async () => {
		const view = await mount();
		await click(phaseHead("plan execution"));
		await click(turnHead("b1"));
		await click(turnHead("a2"));
		turnHead("b1").focus();
		const node = turnHead("b1");
		await view.show(detailOf());
		expect(openPhases()).toEqual(["code review", "plan execution"]);
		expect(openTurns()).toEqual(["b1"]);
		expect(turnHead("b1")).toBe(node);
		expect(document.activeElement).toBe(node);
	});

	it("fetches a turn once and pages to its end", async () => {
		whisper.add("a1", 1, { text: "oldest" });
		whisper.add("a1", 49);
		whisper.add("a1", 1, { text: "newest" });
		await mount();
		await click(turnHead("a1"));
		await click(turnHead("a1"));
		await click(turnHead("a1"));
		expect(whisper.calls("a1")).toHaveLength(1);
		expect(lines("a1")).toHaveLength(50);
		expect(texts("a1")[0]).toBe("newest");

		await click(button(EARLIER));
		expect(whisper.calls("a1").map((call) => call.before)).toEqual([
			null,
			`c${whisper.ids("a1")[49]}`,
		]);
		expect(lines("a1")).toHaveLength(51);
		expect(texts("a1").at(-1)).toBe("oldest");
		expect(screen.queryByRole("button", { name: EARLIER })).toBeNull();
	});

	it("a failed turn read affects that turn only", async () => {
		whisper.add("a1", 1, { text: "from a1" });
		whisper.add("a2", 1, { text: "from a2" });
		const view = await mount();
		whisper.read.mockResolvedValueOnce(failed);
		await click(turnHead("a1"));
		expect(turnEl("a1").textContent).toContain("can't read entries");
		expect(texts("a2")).toEqual(["from a2"]);

		await click(button("retry"));
		expect(texts("a1")).toEqual(["from a1"]);
		expect(screen.queryByRole("button", { name: "retry" })).toBeNull();

		whisper.read.mockResolvedValueOnce(failed);
		await view.show(detailOf());
		expect(texts("a2")).toEqual(["from a2"]);
		// Above the entries: it is the newest ones that are missing.
		expect(
			turnEl("a2").querySelector(".tlt-body")!.firstElementChild!.textContent,
		).toContain("can't read entries");
		expect(texts("a1")).toEqual(["from a1"]);
	});

	it("shows a reading line until the first page is in", async () => {
		whisper.hold();
		await mount();
		expect(turnEl("a2").querySelector(".ld")!.textContent).toBe(
			"reading entries",
		);
		await act(async () => whisper.release());
		expect(turnEl("a2").querySelector(".ld")).toBeNull();
	});

	it("every entry names its actor and a block reads as handoff or handback", async () => {
		whisper.add("a2", 1, {
			actor: "ai-whisper",
			kind: "block",
			text: "please",
		});
		whisper.add("a2", 1, { actor: "claude", kind: "message" });
		whisper.add("a2", 1, { actor: "supervisor", kind: "event" });
		whisper.add("a2", 1, { actor: "codex", kind: "block", text: "done" });
		await mount();
		expect(
			lines("a2").map((el) => el.querySelector(".who")!.textContent),
		).toEqual(["codex", "supervisor", "claude", "ai-whisper"]);
		expect(texts("a2")[0]).toBe("handback · done");
		expect(texts("a2")[3]).toBe("handoff · please");
		expect(lines("a2")[0].querySelector(".ag--codex")).not.toBeNull();
		expect(lines("a2")[0].querySelector(".tm")!.textContent).toBe("19:00");
	});

	it("messages wrap in the foreground colour and tools stay muted on one line", async () => {
		whisper.add("a2", 1, { kind: "tool" });
		whisper.add("a2", 1, { kind: "message" });
		whisper.add("a2", 1, { kind: "block" });
		whisper.add("a2", 1, { kind: "event" });
		await mount();
		expect(lines("a2").map((el) => el.className)).toEqual([
			"tle event",
			"tle block",
			"tle said",
			"tle run",
		]);
	});

	const spaced = () => {
		for (const [at, kind] of [
			[40, "message"],
			[28, "tool"],
			[23, "message"],
			[17, "message"],
		] as const) {
			whisper.add("a2", 1, { at: ago(at), kind });
		}
	};

	it("draws a gap line of more than 5 minutes and names no cause", async () => {
		spaced();
		await mount();
		expect(lines("a2").map((el) => el.className)).toEqual([
			"tle said",
			"tle gap",
			"tle said",
			"tle run",
			"tle gap",
			"tle said",
		]);
		expect(
			[...turnEl("a2").querySelectorAll(".gap")].map((el) => el.textContent),
		).toEqual(["6m with no entry", "12m with no entry"]);
	});

	it("the switch hides tools and gaps, and collapse all closes everything", async () => {
		spaced();
		await mount();
		const everything = button("everything");
		const said = button("what they said");
		expect(everything).toHaveAttribute("aria-pressed", "true");
		await click(said);
		expect(said).toHaveAttribute("aria-pressed", "true");
		expect(lines("a2").map((el) => el.className)).toEqual([
			"tle said",
			"tle said",
			"tle said",
		]);
		await click(everything);
		expect(lines("a2")).toHaveLength(6);

		await click(phaseHead("plan writing"));
		await click(button("collapse all"));
		expect(openPhases()).toEqual([]);
		expect(openTurns()).toEqual([]);
		await click(phaseHead("code review"));
		expect(openTurns()).toEqual([]);
	});

	it("an ai-whisper item is a muted row", async () => {
		await mount(
			detailOf([
				phase("code-review", [
					turn("a2"),
					turn("w1", {
						agent: "ai-whisper",
						role: null,
						round: null,
						summary: null,
					}),
				]),
			]),
		);
		const item = turnEl("w1");
		expect(item.className).toBe("tlt ai-whisper closed");
		expect(item.querySelector(".nm")!.textContent).toBe("ai-whisper");
		expect(item.querySelector(".ti")).toBeNull();
		expect(turnEl("a2").querySelector(".nm")!.className).toContain(
			"ag--claude",
		);
	});

	it("phase and turn rows show range, duration and round count", async () => {
		await mount(
			detailOf([
				phase(
					"code-review",
					[
						turn("a2", { round: 3, startedAt: ago(5), endedAt: null }),
						turn("a1", { agent: "codex", round: 2 }),
					],
					{ startedAt: ago(46), endedAt: null },
				),
				phase("plan-writing", [turn("c1", { round: null })], {
					startedAt: ago(26 * 60),
					endedAt: ago(46),
				}),
				phase("x", [], { name: null, startedAt: null, endedAt: ago(26 * 60) }),
			]),
		);
		expect(phaseHeads().map((el) => el.textContent)).toEqual([
			"▾code review46m · 3 rounds19:14 → now",
			"▸plan writing25h 14m".replace("25h 14m", "1d 1h") +
				"Dec 8 18:00 → 19:14",
			"▸before the first phase",
		]);
		expect(turnHead("a2").textContent).toBe("▾claudesummary of a219:55 → now");
		expect(turnHead("a1").textContent).toBe("▸codexsummary of a119:30 → 19:50");
	});

	it("every control is a button or a focusable row", async () => {
		whisper.add("a2", 60);
		await mount();
		await click(button("what they said"));
		const controls = all(".tl-hd, .idb-seg > *, .tle.more, .idb-act");
		expect(controls.length).toBeGreaterThan(6);
		for (const el of controls) expect(el.tagName).toBe("BUTTON");
	});
});

describe("RunTimeline following", () => {
	it("following: running with the newest turn open refreshes on each detail", async () => {
		const view = await mount();
		expect(status()).toBe("following");
		await view.show(detailOf());
		await view.show(detailOf());
		expect(whisper.calls("a2")).toHaveLength(3);
	});

	it("following: nothing new with the newest turn closed", async () => {
		const view = await mount();
		await click(turnHead("a2"));
		expect(status()).toBe("nothing new");
		await view.show(detailOf());
		expect(whisper.calls("a2")).toHaveLength(1);
		await click(turnHead("a2"));
		expect(status()).toBe("following");
		await click(phaseHead("code review"));
		expect(status()).toBe("nothing new");
	});

	it("following: nothing new once the run halted", async () => {
		const view = await mount();
		await view.show(detailOf(threePhases(), "halted"));
		expect(status()).toBe("nothing new");
	});

	it("following: nothing new as soon as the list says the run halted", async () => {
		const view = await mount();
		expect(status()).toBe("following");
		row = makeRow({ run: { id: "a", state: "halted" } });
		await view.show(detailOf(threePhases(), "running"));
		expect(status()).toBe("nothing new");
	});

	it("following: nothing new with only an older turn open", async () => {
		const view = await mount();
		await click(turnHead("a1"));
		await click(turnHead("a2"));
		expect(status()).toBe("nothing new");
		whisper.read.mockClear();
		await view.show(detailOf());
		expect(whisper.read).not.toHaveBeenCalled();
	});

	const withNewTurn = () => {
		const [current, ...older] = threePhases();
		const turns = [turn("a3", { endedAt: null }), ...current.turns];
		return [{ ...current, turns }, ...older];
	};

	it("a turn that starts while following opens by itself", async () => {
		const view = await mount();
		whisper.read.mockClear();
		await view.show(detailOf(withNewTurn()));
		expect(openTurns()).toEqual(["a3", "a2"]);
		expect(whisper.calls("a3")).toHaveLength(1);
		expect(whisper.calls("a2")).toHaveLength(1);
		expect(status()).toBe("following");
		await view.show(detailOf(withNewTurn()));
		expect(whisper.calls("a2")).toHaveLength(1);
	});

	it("a new phase that starts while following opens with its turn", async () => {
		const view = await mount();
		await view.show(
			detailOf([
				phase("wrap-up", [turn("z1")], { startedAt: ago(1), endedAt: null }),
				...threePhases(),
			]),
		);
		expect(openPhases()).toEqual(["wrap up", "code review"]);
		expect(openTurns()).toEqual(["z1", "a2"]);
	});

	it("a turn that starts while nothing is followed stays closed", async () => {
		const view = await mount();
		await click(turnHead("a2"));
		await view.show(detailOf(withNewTurn()));
		expect(openTurns()).toEqual([]);
	});

	it("reads once under StrictMode and nothing after the view closes", async () => {
		const view = render(
			<StrictMode>
				<RunTimeline row={row} detail={detailOf()} now={NOW} />
			</StrictMode>,
		);
		await flush();
		expect(whisper.read).toHaveBeenCalledTimes(1);
		view.unmount();
		await flush();
		expect(whisper.read).toHaveBeenCalledTimes(1);
	});
});

describe("RunTimeline in the overlay", () => {
	it("the turn's row takes the focus from a control in it that goes away", async () => {
		whisper.add("a2", 60);
		let emit: (event: AutoRunDetailEvent) => void = () => {};
		const no = async () => ({ ok: false, reason: "disabled" });
		const state = { kind: "ready", runs: [row], readAt: NOW, shownRoot: null };
		(window as unknown as { phingoo: unknown }).phingoo = {
			autoRuns: {
				getState: async () => state,
				onState: () => () => {},
				refresh: async () => {},
				setView: async () => {},
				onRunDetail: (cb: typeof emit) => {
					emit = cb;
					return () => {};
				},
				readTurn: whisper.read,
			},
			insights: {
				coverageAnchors: no,
				queryAppTimeSeries: no,
				query: no,
				completedRunCount: async () => null,
			},
			usage: { queryRange: no },
		};
		render(
			<InsightsOverlay
				mainColRef={{ current: null }}
				workspaces={[]}
				initialView={{ view: "runs", runId: "a" }}
				onClose={() => {}}
				onDetach={() => {}}
				onOpenSettings={() => {}}
			/>,
		);
		await flush();
		whisper.read.mockResolvedValueOnce(failed);
		act(() => emit({ runId: "a", ok: true, readAt: NOW, detail: detailOf() }));
		await flush();

		const handedOn = vi.spyOn(turnHead("a2"), "focus");
		for (const name of ["retry", EARLIER]) {
			handedOn.mockClear();
			const control = button(name);
			control.focus();
			await click(control);
			expect(control).not.toBeInTheDocument();
			// Scrolling the row into view would throw the reader back to the top.
			expect(handedOn).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
			expect(document.activeElement).toBe(turnHead("a2"));
		}
		fireEvent.keyDown(document.activeElement!, { key: "Escape" });
		await flush();
		expect(screen.queryByTestId("run-view")).toBeNull();
	});
});
