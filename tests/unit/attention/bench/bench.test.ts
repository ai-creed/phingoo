// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	runBench,
	type BenchOptions,
} from "../../../../scripts/attention-bench/bench";
import {
	formatMisses,
	formatReport,
} from "../../../../scripts/attention-bench/lib/report";

const CLEAR = "\x1b[2J\x1b[H";
const screen = (text: string) => CLEAR + text.replace(/\n/g, "\r\n");
const SPINNER = screen(
	"✻ Cooking… (12s · esc to interrupt)\n\n────────────────────\n❯ \n────────────────────\n  ? for shortcuts",
);
const IDLE = screen(
	"⏺ Done.\n\n────────────────────\n❯ \n────────────────────\n  ? for shortcuts",
);
const START = 1_700_000_000_000;

let root: string;

function writeSession(
	split: string,
	id: string,
	tier: string,
	labels: [number, string][],
	extra: Record<string, string> = {},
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
	const cast = [
		{ version: 2, width: 80, height: 24 },
		[1.0, "o", SPINNER],
		[11.0, "o", IDLE],
	];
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
			rule: "claude.idle-prompt",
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
});
