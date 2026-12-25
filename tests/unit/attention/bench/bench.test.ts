// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	hostLoad,
	runBench,
	type BenchOptions,
} from "../../../../scripts/attention-bench/bench";
import type { SessionEvent } from "../../../../scripts/attention-bench/lib/format";
import { fakeAdapter } from "../helpers/fakes";
import {
	formatMisses,
	formatReport,
} from "../../../../scripts/attention-bench/lib/report";

const CLEAR = "\x1b[2J\x1b[H";
const screen = (text: string) => CLEAR + text.replace(/\n/g, "\r\n");
// The bench mechanics under test must not depend on any one CLI's screen
// rules: sessions are replayed with a stand-in adapter that reads the first
// word of the screen (helpers/fakes.ts). The rest of each screen is what the
// legacy raw-output baseline matches on.
const SPINNER = screen("SPIN ✻ Cooking… (12s · esc to interrupt)");
const IDLE = screen("IDLE\n⏺ Done.");
const stubAdapter = fakeAdapter("claude");
const START = 1_700_000_000_000;

let root: string;

function writeSession(
	split: string,
	id: string,
	tier: string,
	labels: [number, string][],
	extra: Record<string, string> = {},
	driverEvents: { name: string; data: unknown }[] = [],
	castEvents: unknown[] = [
		[1.0, "o", SPINNER],
		[11.0, "o", IDLE],
	],
) {
	const dir = path.join(
		root,
		"benchmarks/attention",
		split,
		"claude",
		"1.0.0",
		id,
	);
	mkdirSync(dir, { recursive: true });
	const cast = [{ version: 2, width: 80, height: 24 }, ...castEvents];
	writeFileSync(
		path.join(dir, "session.cast"),
		`${cast.map((l) => JSON.stringify(l)).join("\n")}\n`,
	);
	writeFileSync(
		path.join(dir, "events.jsonl"),
		labels
			.map(([sec, state]) =>
				JSON.stringify({
					ts: START + sec * 1000,
					kind: "driver",
					name: "label",
					data: { state, basis: "driver.test" },
				}),
			)
			.concat(
				driverEvents.map((e) =>
					JSON.stringify({ ts: START + 30_000, kind: "driver", ...e }),
				),
			)
			.join("\n") + "\n",
	);
	writeFileSync(
		path.join(dir, "meta.json"),
		JSON.stringify({
			id,
			cli: "claude",
			cliVersion: "1.0.0",
			tier,
			repo: "r",
			scenario: "s",
			command: "claude",
			cols: 80,
			rows: 24,
			startedAtMs: START,
			durationSec: 21,
			exitCode: null,
			origin: "phingoo",
		}),
	);
	for (const [name, content] of Object.entries(extra)) {
		writeFileSync(path.join(dir, name), content);
	}
}

const options = (over: Partial<BenchOptions> = {}): BenchOptions => ({
	repoRoot: root,
	split: "corpus",
	cli: null,
	tier: null,
	mode: "screen",
	detector: "new",
	misses: 0,
	adapterFor: (cli) => (cli === "claude" ? stubAdapter : null),
	...over,
});

beforeAll(() => {
	root = mkdtempSync(path.join(os.tmpdir(), "attention-bench-"));
	// Truth: working 1-11, done 11-21. Detector: working 1.05, done 11.95.
	writeSession("corpus", "real-1", "real-model", [
		[1, "working"],
		[11, "done"],
	]);
	writeSession("corpus", "scripted-1", "scripted-model", [
		[1, "working"],
		[11, "waiting"],
	]);
	writeSession("corpus", "unlabelled", "real-model", []);
	writeSession("corpus", "broken", "real-model", [[1, "working"]], {
		"DRIVER_ERROR.txt": "boom",
	});
	writeSession("heldout", "held-1", "real-model", [
		[1, "working"],
		[11, "done"],
	]);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("runBench", () => {
	it("scores the corpus per tier and reports what it skipped", async () => {
		const { result } = await runBench(options());
		expect(result.sessions).toMatchObject({
			found: 4,
			scored: 2,
			skipped: { "no labels": 1, "driver error (labels untrusted)": 1 },
		});
		expect(result.tiers.map((t) => t.tier)).toEqual([
			"real-model",
			"scripted-model",
		]);
		const real = result.tiers[0].overall;
		// 20 labelled seconds; wrong for 0.05 s (start) + 0.95 s (done settle).
		expect(real.agentHours).toBeCloseTo(20 / 3600, 9);
		expect(real.agreementStrict).toBeCloseTo(19 / 20, 9);
		expect(real.agreementGrace).toBeCloseTo(1, 9);
		expect(real.falseWaiting).toBe(0);
		expect(real.delay.done.p95Sec).toBeCloseTo(0.95, 9);
		const scripted = result.tiers[1].overall;
		expect(scripted.waitingIntervals).toBe(1);
		expect(scripted.missedWaitingShare).toBe(1);
		expect(result.perSession?.map((s) => s.id).sort()).toEqual([
			"real-1",
			"scripted-1",
		]);
		const text = formatReport(result);
		expect(text).toContain("== tier: real-model");
		expect(text).toContain("95.00%");
	});

	it("filters by tier and scores the legacy baseline on the same recordings", async () => {
		const { result } = await runBench(
			options({ tier: "real-model", detector: "legacy-last" }),
		);
		expect(result.tiers).toHaveLength(1);
		// "esc to interrupt" is a legacy WAITING pattern: the spinner reads as
		// waiting for the whole turn; the idle screen's "Done." reads as ready.
		expect(result.tiers[0].overall.falseWaiting).toBe(1);
		expect(result.tiers[0].overall.agreementStrict).toBe(0.5);
		expect(result.notes.join(" ")).toContain("cannot be scored");
	});

	it("prints the worst disagreements with the screen for the corpus split", async () => {
		const { misses } = await runBench(options({ misses: 1 }));
		expect(misses).toHaveLength(1);
		expect(misses[0]).toMatchObject({
			sessionId: "scripted-1",
			truth: "waiting",
			detected: "done",
			rule: "fake.idle",
		});
		expect(misses[0].screen?.join("\n")).toContain("⏺ Done.");
		expect(formatMisses(misses)).toContain(
			"true=waiting (driver.test)  detected=done",
		);
	});

	it("refuses --misses for the held-out split and returns aggregates only", async () => {
		await expect(
			runBench(options({ split: "heldout", misses: 3 })),
		).rejects.toThrow(/held-out/);
		await expect(
			runBench(options({ split: "all", misses: 3 })),
		).rejects.toThrow(/held-out/);
		const { result, misses } = await runBench(options({ split: "heldout" }));
		expect(misses).toEqual([]);
		expect(result.perSession).toBeUndefined();
		expect(result.tiers[0].overall.sessions).toBe(1);
	});
	describe("host-load rule", () => {
		let loadRoot: string;
		beforeAll(() => {
			const saved = root;
			loadRoot = mkdtempSync(path.join(os.tmpdir(), "attention-bench-load-"));
			root = loadRoot;
			const labels: [number, string][] = [
				[1, "working"],
				[11, "done"],
			];
			const load = (atStart: number, atEnd: number, cpus?: number) => [
				{ name: "machine-load", data: { atStart, atEnd, cpus } },
			];
			writeSession("corpus", "calm", "real-model", labels, {}, load(1, 3, 4));
			// 9 > 2 x 4 at the end only: skipped.
			writeSession("corpus", "busy", "real-model", labels, {}, load(1, 9, 4));
			// The same load on a 16-CPU recorder is fine.
			writeSession("corpus", "big", "real-model", labels, {}, load(1, 9, 16));
			writeSession("corpus", "no-event", "real-model", labels);
			root = saved;
		});
		afterAll(() => rmSync(loadRoot, { recursive: true, force: true }));
		const ids = (r: { perSession?: { id: string }[] }) =>
			r.perSession?.map((s) => s.id).sort();

		it("skips sessions recorded above 2x the CPU count, counts them, and counts the unknown ones", async () => {
			const { result } = await runBench(options({ repoRoot: loadRoot }));
			expect(ids(result)).toEqual(["big", "calm", "no-event"]);
			expect(result.sessions).toMatchObject({
				found: 4,
				scored: 3,
				skipped: { "host load > 2x CPUs (timing untrusted)": 1 },
				loadUnknown: 1,
				maxLoadPerCpu: 2,
			});
			const text = formatReport(result);
			expect(text).toContain(
				"skipped: 1 host load > 2x CPUs (timing untrusted)",
			);
			expect(text).toContain("1 scored with host load unknown");
		});

		it("takes the threshold as an option and can be switched off", async () => {
			const strict = await runBench(
				options({ repoRoot: loadRoot, maxLoadPerCpu: 0.5 }),
			);
			// calm: 3 > 0.5 x 4; busy: 9 > 2; big: 9 > 8.
			expect(ids(strict.result)).toEqual(["no-event"]);
			expect(strict.result.sessions.skipped).toEqual({
				"host load > 0.5x CPUs (timing untrusted)": 3,
			});
			const off = await runBench(
				options({ repoRoot: loadRoot, maxLoadPerCpu: null }),
			);
			expect(ids(off.result)).toEqual(["big", "busy", "calm", "no-event"]);
			expect(off.result.sessions).toMatchObject({
				skipped: {},
				loadUnknown: 0,
				maxLoadPerCpu: null,
			});
		});

		it("reads only the recorder's load event", () => {
			const event = (name: string, data: unknown): SessionEvent => ({
				ts: 1,
				kind: "driver",
				name,
				data,
			});
			expect(hostLoad([], 4)).toBeNull();
			expect(hostLoad([event("label", { atStart: 99, atEnd: 99 })], 4)).toBe(
				null,
			);
			expect(
				hostLoad([event("machine-load", { atStart: 1, atEnd: 2 })], 4),
			).toEqual({ atStart: 1, atEnd: 2, cpus: 4 });
			expect(
				hostLoad([event("machine-load", { atStart: 1, atEnd: 2, cpus: 8 })], 4),
			).toEqual({ atStart: 1, atEnd: 2, cpus: 8 });
			expect(hostLoad([event("machine-load", { atStart: "x" })], 4)).toBeNull();
			// A hook payload that happens to carry the same name is not it.
			expect(
				hostLoad(
					[
						{
							ts: 1,
							kind: "hook",
							name: "machine-load",
							data: { atStart: 99, atEnd: 99 },
						},
					],
					4,
				),
			).toBeNull();
		});
	});

	it("feeds the agents' own terminal state reports unless switched off, and says so", async () => {
		const oscRoot = mkdtempSync(path.join(os.tmpdir(), "attention-bench-osc-"));
		const saved = root;
		root = oscRoot;
		try {
			const osc = (body: string) => `\x1b]7501;${body}\x1b\\`;
			// The screen never changes; only the reports tell the story.
			writeSession(
				"corpus",
				"osc-1",
				"scripted-model",
				[
					[1, "working"],
					[11, "done"],
				],
				{},
				[],
				[
					[1.0, "o", `plain text${osc("state=working:app=codex")}`],
					[11.0, "o", osc("state=done:app=codex")],
				],
			);
			const on = await runBench(options());
			// Wrong for the two hold times only: 0.15 s + 0.4 s of 20 s.
			expect(on.result.tiers[0].overall.agreementStrict).toBeCloseTo(
				(20 - 0.55) / 20,
				9,
			);
			expect(on.result.notes.join(" ")).not.toContain("terminal-state off");
			const off = await runBench(options({ terminalState: false }));
			expect(off.result.tiers[0].overall.agreementStrict).toBe(0);
			expect(off.result.notes.join(" ")).toContain("--terminal-state off");
		} finally {
			root = saved;
			rmSync(oscRoot, { recursive: true, force: true });
		}
	});
});
