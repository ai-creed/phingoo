import { beforeEach, describe, expect, it, vi } from "vitest";
import { virtualClock } from "../../../../scripts/attention-eval/lib/virtual-clock";
import { findStatusCall } from "../../../../services/attention/conversation/read-turn-reply";
import { StatusCallLookups } from "../../../../services/attention/shadow/status-call-lookups";
import { CLAUDE_ID } from "../transcript/lines";

vi.mock("../../../../services/attention/conversation/read-turn-reply", () => ({
	findStatusCall: vi.fn(),
}));

const flush = () => new Promise((resolve) => setImmediate(resolve));
const NEVER = new Promise<never>(() => {});

/** One report's lookup, and the times its tries began at. */
async function lookup() {
	const clock = virtualClock();
	const used = new Set<string>();
	const lookups = new StatusCallLookups("/home", clock, used);
	const tries: number[] = [];
	const answers: Array<(callId: string | null) => void> = [];
	vi.mocked(findStatusCall).mockImplementation(() => {
		tries.push(clock.now());
		return new Promise((resolve) => answers.push(resolve));
	});
	let bound = true;
	const find = () =>
		lookups.find({
			ref: { provider: "claude", conversationId: CLAUDE_ID },
			notBefore: 0,
			state: "ready",
			atMs: 0,
			stillBound: () => bound,
		});
	const results: string[] = [];
	void find().then((r) => results.push(r));
	await flush();
	async function advance(to: number) {
		while (clock.now() < to) {
			clock.advanceTo(Math.min(clock.now() + 10, to));
			await flush();
		}
	}
	async function answer(callId: string | null) {
		answers.at(-1)!(callId);
		await flush();
	}
	return {
		clock,
		used,
		tries,
		results,
		find,
		advance,
		answer,
		answerAll(callId: string) {
			for (const resolve of answers) resolve(callId);
		},
		leave() {
			bound = false;
			lookups.cancel();
		},
	};
}

beforeEach(() => {
	vi.mocked(findStatusCall).mockReset();
});

describe("StatusCallLookups", () => {
	it("tries until 1,900 ms and not after", async () => {
		const h = await lookup();
		vi.mocked(findStatusCall).mockImplementation(async () => {
			h.tries.push(h.clock.now());
			return null;
		});
		await h.answer(null);
		await h.advance(5_000);
		expect(h.tries).toEqual([
			0, 250, 500, 750, 1_000, 1_250, 1_500, 1_750, 1_900,
		]);
		expect(h.results).toEqual(["not-found"]);
		expect(h.clock.pendingTimers()).toBe(0);
	});

	it.each([
		[2_000, 2],
		[2_001, 1],
		[60_000, 1],
	])("woken at %i ms it has tried %i times", async (at, tries) => {
		const h = await lookup();
		await h.answer(null);
		h.clock.jumpTo(at);
		await flush();
		expect(h.tries).toHaveLength(tries);
		expect(h.results).toEqual(tries === 1 ? ["not-found"] : []);
	});

	it.each([
		[2_249, "found"],
		[2_250, "not-found"],
	])(
		"an answer at %i ms to a try begun in time is %s",
		async (at, expected) => {
			const h = await lookup();
			// Ahead of the timer that ends the wait.
			h.clock.now = () => at;
			await h.answer("call-1");
			expect(h.results).toEqual([expected]);
			expect([...h.used]).toEqual(expected === "found" ? ["call-1"] : []);
			expect(h.clock.pendingTimers()).toBe(0);
		},
	);

	it("a try may go on for two seconds after the report", async () => {
		const h = await lookup();
		await h.answer(null);
		await h.advance(250);
		const tries = vi.mocked(findStatusCall).mock.calls;
		expect(tries).toHaveLength(2);
		for (const [at, may] of [
			[2_000, true],
			[2_001, false],
		] as const) {
			h.clock.now = () => at;
			for (const [query] of tries) expect(query.mayRead()).toBe(may);
		}
	});

	it("each report has two seconds from its own arrival", async () => {
		const h = await lookup();
		await h.advance(1_000);
		vi.mocked(findStatusCall).mockImplementation(async () => {
			h.tries.push(h.clock.now());
			return null;
		});
		void h.find().then((r) => h.results.push(r));
		await h.advance(2_890);
		expect(h.results).toEqual(["not-found"]);
		await h.advance(10_000);
		expect(h.tries).toEqual([
			0, 1_000, 1_250, 1_500, 1_750, 2_000, 2_250, 2_500, 2_750, 2_900,
		]);
		expect(h.results).toEqual(["not-found", "not-found"]);
		expect(h.clock.pendingTimers()).toBe(0);
	});

	it("answers in the order asked", async () => {
		const h = await lookup();
		vi.mocked(findStatusCall).mockResolvedValue("call-2");
		void h.find().then((r) => h.results.push(`second ${r}`));
		await h.advance(100);
		expect([...h.used]).toEqual(["call-2"]);
		expect(h.results).toEqual([]);
		await h.answer("call-1");
		expect(h.results).toEqual(["found", "second found"]);
	});

	it("one call confirms one report, also when two see it at once", async () => {
		const h = await lookup();
		const next = h.find();
		await flush();
		vi.mocked(findStatusCall).mockResolvedValue(null);
		h.answerAll("call-1");
		await h.advance(3_000);
		expect(h.results).toEqual(["found"]);
		expect(await next).toBe("not-found");
	});

	it("a try that never answers ends with the terminal", async () => {
		vi.mocked(findStatusCall).mockReturnValue(NEVER);
		const h = await lookup();
		h.leave();
		await flush();
		expect(h.results).toEqual(["unbound"]);
		expect(h.clock.pendingTimers()).toBe(0);
	});
});
