import { beforeEach, describe, expect, it } from "vitest";
import {
	createTurnEntries,
	type TurnEntriesStore,
} from "../../../../src/features/auto-runs/logic/turn-entries.js";
import { failed, fakeWhisper, type FakeEntry } from "./fake-whisper.js";

let whisper: ReturnType<typeof fakeWhisper>;
let store: TurnEntriesStore;

const settle = () => new Promise((resolve) => setImmediate(resolve));
const shown = (turnId: string) =>
	(store.get(turnId).entries as FakeEntry[]).map((entry) => entry.id);
const befores = (turnId: string) =>
	whisper.calls(turnId).map((call) => call.before);

/** A show that reports `newest` while the given turns are expanded. */
async function show(
	newest: string | null,
	open: string[],
	{ running = true } = {},
) {
	store.setOpen(open);
	store.observe(newest, running);
	await settle();
}

function reset() {
	whisper = fakeWhisper();
	store = createTurnEntries((turnId, before) =>
		whisper.read({ runId: "a", turnId, before }),
	);
	store.attach();
}

beforeEach(reset);

describe("turn entries refresh", () => {
	async function twoPages() {
		whisper.add("A", 60);
		await show("A", ["A"]);
		store.earlier("A");
		await settle();
		whisper.read.mockClear();
	}

	it("a refresh that ends at the same entry reads one page and keeps the older ones", async () => {
		await twoPages();
		await show("A", ["A"]);
		expect(befores("A")).toEqual([null]);
		expect(shown("A")).toEqual(whisper.ids("A"));
		expect(store.get("A").nextCursor).toBeNull();
	});

	it("a refresh after new entries reads as many pages as are shown, by the fresh cursors", async () => {
		whisper.add("A", 120);
		await show("A", ["A"]);
		store.earlier("A");
		await settle();
		const before = shown("A");
		whisper.read.mockClear();
		whisper.add("A", 3);

		whisper.hold();
		await show("A", ["A"]);
		expect(shown("A")).toEqual(before);
		whisper.release();
		// The second page is read after the first is in.
		await settle();

		expect(befores("A")).toEqual([null, `c${whisper.ids("A")[49]}`]);
		expect(shown("A")).toEqual(whisper.ids("A").slice(0, 100));
		expect(store.get("A").nextCursor).toBe(`c${whisper.ids("A")[99]}`);
	});

	it("keeps the old list until every page of the refresh is in", async () => {
		await twoPages();
		const before = shown("A");
		whisper.add("A", 3);
		whisper.read.mockImplementationOnce(whisper.read.getMockImplementation()!);
		whisper.read.mockImplementationOnce(() => new Promise(() => {}));
		await show("A", ["A"]);
		expect(whisper.read).toHaveBeenCalledTimes(2);
		expect(shown("A")).toEqual(before);
	});

	it("one more entry equal to fifty others is shown", async () => {
		await twoPages();
		expect(shown("A")).toHaveLength(60);
		whisper.add("A");
		await show("A", ["A"]);
		expect(shown("A")).toHaveLength(61);
		expect(new Set(shown("A")).size).toBe(61);
		expect(shown("A")).toEqual(whisper.ids("A"));
	});

	it("show earlier pressed during a refresh is read after it", async () => {
		whisper.add("A", 120);
		await show("A", ["A"]);
		whisper.read.mockClear();
		whisper.add("A", 3);

		whisper.hold();
		await show("A", ["A"]);
		store.earlier("A");
		store.earlier("A");
		expect(whisper.read).toHaveBeenCalledTimes(1);
		whisper.release();
		await settle();

		const all = whisper.ids("A");
		expect(befores("A")).toEqual([null, `c${all[49]}`]);
		expect(shown("A")).toEqual(all.slice(0, 100));
	});

	it("a page that fails during a refresh leaves the list as it was", async () => {
		await twoPages();
		const before = shown("A");
		whisper.add("A", 3);
		whisper.read.mockImplementationOnce(whisper.read.getMockImplementation()!);
		whisper.read.mockResolvedValueOnce(failed);
		await show("A", ["A"]);
		expect(shown("A")).toEqual(before);
		expect(store.get("A").status).toBe("failed");

		whisper.read.mockClear();
		await show("A", ["A"]);
		expect(befores("A")).toEqual([null, `c${whisper.ids("A")[49]}`]);
		expect(shown("A")).toEqual(whisper.ids("A"));
		expect(store.get("A").status).toBe("ready");
	});

	it("only the newest open turn of a running run refreshes", async () => {
		whisper.add("A");
		whisper.add("B");
		await show("B", ["A", "B"]);
		whisper.read.mockClear();
		await show("B", ["A", "B"]);
		expect(befores("A")).toEqual([]);
		expect(befores("B")).toEqual([null]);

		whisper.read.mockClear();
		await show("B", ["A"]);
		expect(whisper.read).not.toHaveBeenCalled();
	});
});

describe("turn entries last refresh", () => {
	it("a turn that stops being the newest is refreshed one last time: open, at once", async () => {
		whisper.add("A");
		await show("A", ["A"]);
		whisper.add("A", 1, { kind: "block" });
		whisper.read.mockClear();
		await show("B", ["A", "B"]);
		expect(befores("A")).toEqual([null]);
		expect(shown("A")).toEqual(whisper.ids("A"));

		await show("B", ["A", "B"]);
		await show("B", ["A", "B"]);
		expect(befores("A")).toEqual([null]);
	});

	it("closed: at its next opening", async () => {
		whisper.add("A");
		await show("A", ["A"]);
		await show("A", []);
		whisper.add("A");
		whisper.read.mockClear();
		await show("B", ["B"]);
		expect(befores("A")).toEqual([]);
		await show("B", ["A", "B"]);
		expect(befores("A")).toEqual([null]);
		expect(shown("A")).toEqual(whisper.ids("A"));
		await show("B", ["B"]);
		await show("B", ["A", "B"]);
		expect(befores("A")).toEqual([null]);
	});

	it("run halted: once, and again after it ran and stopped once more", async () => {
		whisper.add("A");
		await show("A", ["A"]);
		whisper.add("A");
		whisper.read.mockClear();
		await show("A", ["A"], { running: false });
		await show("A", ["A"], { running: false });
		expect(befores("A")).toEqual([null]);
		expect(shown("A")).toEqual(whisper.ids("A"));

		await show("A", ["A"]);
		await show("A", ["A"], { running: false });
		await show("A", ["A"], { running: false });
		expect(befores("A")).toEqual([null, null, null]);
	});

	it("a turn that was never read owes nothing", async () => {
		whisper.add("A");
		await show("A", []);
		await show("B", []);
		expect(whisper.read).not.toHaveBeenCalled();
		await show("B", ["A"]);
		await show("B", ["A"]);
		expect(befores("A")).toEqual([null]);
	});

	it.each<[string, () => Promise<void>]>([
		[
			"a refresh",
			async () => {
				await show("A", ["A"]);
				whisper.hold();
				await show("A", ["A"]);
			},
		],
		[
			"the very first read",
			async () => {
				whisper.hold();
				await show("A", ["A"]);
			},
		],
		[
			"a show earlier",
			async () => {
				await show("A", ["A"]);
				whisper.hold();
				store.earlier("A");
			},
		],
	])(
		"the last refresh waits for a read that is already running: %s",
		async (_name, start) => {
			whisper.add("A", 60);
			await start();
			const running = whisper.calls("A").length;
			whisper.add("A", 1, { kind: "block" });
			await show("B", ["A", "B"]);
			expect(whisper.calls("A")).toHaveLength(running);

			whisper.release();
			await settle();
			await settle();
			const after = whisper.calls("A").slice(running);
			expect(after[0].before).toBeNull();
			expect(shown("A")[0]).toBe(whisper.ids("A")[0]);
			expect(new Set(shown("A")).size).toBe(shown("A").length);
			expect(shown("A")).toEqual(whisper.ids("A").slice(0, shown("A").length));

			const settled = whisper.calls("A").length;
			await show("B", ["A", "B"]);
			await show("B", ["A", "B"]);
			expect(whisper.calls("A")).toHaveLength(settled);
		},
	);

	it("a last refresh that fails is tried again at the next show while open", async () => {
		whisper.add("A");
		await show("A", ["A"]);
		const before = shown("A");
		whisper.add("A");
		whisper.read.mockClear();
		whisper.read.mockResolvedValueOnce(failed);
		whisper.read.mockRejectedValueOnce(new Error("unknown run"));
		await show("B", ["A"]);
		expect(befores("A")).toEqual([null]);
		expect(shown("A")).toEqual(before);
		await show("B", ["A"]);
		expect(shown("A")).toEqual(before);
		await show("B", ["A"]);
		await show("B", ["A"]);
		expect(befores("A")).toEqual([null, null, null]);
		expect(shown("A")).toEqual(whisper.ids("A"));
	});

	it("else at its next opening", async () => {
		whisper.add("A");
		await show("A", ["A"]);
		whisper.read.mockResolvedValueOnce(failed);
		await show("B", ["A"]);
		await show("B", []);
		whisper.add("A");
		whisper.read.mockClear();
		await show("B", []);
		expect(whisper.read).not.toHaveBeenCalled();
		await show("B", ["A"]);
		expect(befores("A")).toEqual([null]);
		expect(shown("A")).toEqual(whisper.ids("A"));
	});
});

const STEPS = ["show", "end", "earlier", "retry", "ok", "fail"] as const;
type Step = (typeof STEPS)[number];

const sequences = (length: number): Step[][] =>
	length === 0
		? [[]]
		: sequences(length - 1).flatMap((before) =>
				STEPS.map((step) => [...before, step]),
			);

/**
 * A turn with four pages, one of them shown, where "ok" and "fail" answer the
 * read that waits. `step` tells whether there was anything to answer.
 */
async function heldTurn() {
	reset();
	whisper.add("A", 160);
	await show("A", ["A"]);
	const page = whisper.read.getMockImplementation()!;
	const waiting: ((ok: boolean) => void)[] = [];
	const failing = { refresh: false, earlier: false };
	whisper.read.mockClear();
	whisper.read.mockImplementation(
		(request) =>
			new Promise((resolve) => {
				waiting.push((ok) => {
					failing[request.before === null ? "refresh" : "earlier"] = !ok;
					resolve(ok ? page(request) : failed);
				});
			}),
	);
	let running = true;
	const step = async (what: Step): Promise<boolean> => {
		if (what === "earlier") store.earlier("A");
		else if (what === "retry") store.open("A");
		else if (what === "ok" || what === "fail") {
			const answer = waiting.shift();
			if (!answer) return false;
			answer(what === "ok");
		} else {
			if (what === "end" && running) {
				running = false;
				whisper.add("A", 1, { kind: "block" });
			}
			store.observe("A", running);
		}
		await settle();
		return true;
	};
	return { step, waiting, failing, hasEnded: () => !running };
}

describe("turn entries failures", () => {
	/** Returns the statuses that break the rule. */
	async function play(steps: Step[]) {
		const { step: does, waiting, failing } = await heldTurn();
		const wrong: string[] = [];
		for (const [index, step] of steps.entries()) {
			// The same steps without an answer to nothing are played too.
			if (!(await does(step))) return wrong;
			const want = failing.refresh || failing.earlier ? "failed" : "ready";
			const { status } = store.get("A");
			if (status !== want || waiting.length > 1) {
				wrong.push(`${steps.slice(0, index + 1)}: ${status}, not ${want}`);
			}
		}
		return wrong;
	}

	it("a failed show earlier stays visible when the turn has ended meanwhile", async () => {
		expect(await play(["earlier", "end", "fail", "ok"])).toEqual([]);
	});

	it("a failure stays visible until its own read succeeds, whatever is read meanwhile", async () => {
		const wrong: string[] = [];
		for (const steps of sequences(5)) wrong.push(...(await play(steps)));
		expect(wrong.length, wrong.slice(0, 5).join("\n")).toBe(0);
	});

	it("a failed show earlier is over once no older entry is left", async () => {
		whisper.add("A", 60);
		await show("A", ["A"]);
		whisper.read.mockResolvedValueOnce(failed);
		store.earlier("A");
		await settle();
		whisper.read.mockResolvedValueOnce({
			ok: true,
			entries: [],
			nextCursor: null,
		});
		await show("A", ["A"]);
		expect(store.get("A").status).toBe("ready");
	});

	it.each<[string, (string | null)[], () => Promise<void>]>([
		["a refresh", [null], () => show("B", ["A"])],
		["a show earlier", ["c11"], async () => store.earlier("A")],
		[
			"both",
			[null, "c11"],
			async () => {
				await show("B", ["A"]);
				store.earlier("A");
			},
		],
	])(
		"a retry of %s that is pressed again while it runs reads nothing twice",
		async (_name, reads, fail) => {
			whisper.add("A", 60);
			await show("A", ["A"]);
			whisper.read.mockResolvedValueOnce(failed);
			if (reads.length > 1) whisper.read.mockResolvedValueOnce(failed);
			await fail();
			await settle();
			expect(store.get("A").status).toBe("failed");

			whisper.read.mockClear();
			whisper.hold();
			store.open("A");
			store.open("A");
			await settle();
			store.open("A");
			expect(whisper.calls("A")).toHaveLength(1);
			whisper.release();
			await settle();
			expect(befores("A")).toEqual(reads);
			expect(store.get("A").status).toBe("ready");
		},
	);
});

describe("turn entries asked for while something else is read", () => {
	/** Plays the steps, then answers until nothing waits. Returns what is wrong. */
	async function play(before: Step[], last: Step) {
		const { step, waiting, hasEnded } = await heldTurn();
		for (const each of before) if (!(await step(each))) return [];
		const asked = befores("A").length;
		await step(last);
		while (waiting.length > 0) await step("ok");

		const reads = befores("A").slice(asked);
		const { status, stale } = store.get("A");
		const all = whisper.ids("A");
		const rules: [string, boolean][] = [
			["read twice", new Set(reads).size === reads.length],
			["a retry ends the failure", last !== "retry" || status === "ready"],
			["older entries come", last !== "earlier" || shown("A").length >= 100],
			// Without an end a show may be skipped: the next one brings another.
			[
				"an ended turn is up to date",
				last === "earlier" ||
					!hasEnded() ||
					(!stale && shown("A")[0] === all[0]),
			],
		];
		return rules
			.filter(([, holds]) => !holds)
			.map(([rule]) => `${[...before, last]}: ${rule} (${reads})`);
	}

	it.each<Step>(["retry", "show"])(
		"a failed last refresh is repeated after a show earlier that runs (%s)",
		async (last) => {
			expect(await play(["end", "fail", "earlier"], last)).toEqual([]);
			expect(befores("A").filter((cursor) => cursor === null)).toHaveLength(2);
		},
	);

	it("whatever runs and is asked for, it is served once after that and never twice", async () => {
		const wrong: string[] = [];
		for (const length of [0, 1, 2, 3, 4]) {
			for (const before of sequences(length)) {
				for (const last of ["retry", "show", "end", "earlier"] as const) {
					wrong.push(...(await play(before, last)));
				}
			}
		}
		expect(wrong.length, wrong.slice(0, 5).join("\n")).toBe(0);
	});
});

describe("turn entries retry and leaving", () => {
	it("opening a turn again retries what failed", async () => {
		whisper.add("A", 60);
		whisper.read.mockResolvedValueOnce(failed);
		await show(null, ["A"]);
		expect(store.get("A")).toMatchObject({ status: "failed", entries: [] });
		store.open("A");
		await settle();
		expect(shown("A")).toHaveLength(50);

		whisper.read.mockResolvedValueOnce(failed);
		store.earlier("A");
		await settle();
		expect(store.get("A").status).toBe("failed");
		whisper.read.mockClear();
		store.open("A");
		await settle();
		expect(befores("A")).toEqual([`c${whisper.ids("A")[49]}`]);
		expect(shown("A")).toEqual(whisper.ids("A"));
	});

	it("entries stay out of date after a failed refresh until one succeeds, also when earlier ones are read", async () => {
		whisper.add("A", 60);
		await show("A", ["A"]);
		whisper.add("A");
		whisper.read.mockResolvedValueOnce(failed);
		await show("B", ["A"]);
		const outdated = { status: "failed", stale: true };
		expect(store.get("A")).toMatchObject(outdated);

		store.earlier("A");
		await settle();
		expect(shown("A")).toEqual(whisper.ids("A").slice(1));
		expect(store.get("A")).toMatchObject(outdated);

		whisper.read.mockClear();
		whisper.hold();
		store.open("A");
		expect(store.get("A")).toMatchObject(outdated);
		whisper.release();
		await settle();
		expect(befores("A")[0]).toBeNull();
		expect(shown("A")).toEqual(whisper.ids("A"));
		expect(store.get("A")).toMatchObject({ status: "ready", stale: false });
	});

	it("opening a turn again repeats both reads when both failed, the refresh first", async () => {
		whisper.add("A", 60);
		await show("A", ["A"]);
		whisper.read.mockResolvedValueOnce(failed).mockResolvedValueOnce(failed);
		await show("B", ["A"]);
		store.earlier("A");
		await settle();
		expect(store.get("A")).toMatchObject({ status: "failed", stale: true });

		whisper.read.mockClear();
		store.open("A");
		await settle();
		expect(befores("A")).toEqual([null, `c${whisper.ids("A")[49]}`]);
		expect(shown("A")).toEqual(whisper.ids("A"));
		expect(store.get("A")).toMatchObject({ status: "ready", stale: false });
	});

	it("once detached no read starts and a late answer changes nothing", async () => {
		whisper.add("A", 120);
		await show("A", ["A"]);
		store.earlier("A");
		await settle();
		const before = shown("A");
		whisper.add("A", 3);
		whisper.hold();
		await show("A", ["A"]);
		store.earlier("A");
		whisper.read.mockClear();

		store.detach();
		whisper.release();
		await settle();
		store.open("B");
		store.observe("A", true);
		store.earlier("A");
		await settle();
		expect(whisper.read).not.toHaveBeenCalled();
		expect(shown("A")).toEqual(before);
	});
});
