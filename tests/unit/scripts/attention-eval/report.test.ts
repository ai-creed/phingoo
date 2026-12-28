import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { evaluateCorpus } from "../../../../scripts/attention-eval/lib/evaluate";
import {
	buildReport,
	type ReportInput,
} from "../../../../scripts/attention-eval/lib/report";
import type { CapabilityScore } from "../../../../scripts/attention-eval/lib/score";
import {
	corpusRoot,
	exit,
	label,
	paint,
	screen,
	setTitle,
	storeSession,
} from "./make-session";

const score: CapabilityScore = {
	labelled: 40,
	predicted: 0,
	truePositives: 0,
	falsePositives: 0,
	misses: 0,
	abstentions: 0,
	uncertain: 0,
	unlabelled: 0,
	unscoredPredictions: 0,
	coverageMs: 12_500,
	precision: null,
	recall: null,
	p95DelayMs: null,
	timedMatches: 0,
	untimedMatches: 0,
	missedCaseIds: [],
};

type Row = ReportInput["rows"][number];

function row(o: Partial<Row> = {}): Row {
	return {
		provider: "claude",
		capability: "working",
		variant: "candidate",
		labelSource: "recording",
		cliVersions: ["2.1.352"],
		score,
		...o,
	};
}

function input(o: Partial<ReportInput> = {}): ReportInput {
	return {
		meta: {
			sourceRevision: "abc123",
			corpusCommit: "def456",
			config: { split: "corpus", recordingCpus: 10 },
			counts: { "claude sessions": 3 },
		},
		rows: [],
		combinedWaits: {},
		limitations: [],
		labellingTokens: 0,
		...o,
	};
}

/** The cells of each table row that starts with `cli`, under the header. */
function table(markdown: string, cli: string): Record<string, string>[] {
	const lines = markdown.split("\n");
	const cells = (line: string) =>
		line
			.split("|")
			.slice(1, -1)
			.map((cell) => cell.trim());
	const header = cells(lines.find((l) => l.startsWith("| CLI |")) as string);
	return lines
		.filter((l) => l.startsWith(`| ${cli} |`))
		.map((l) =>
			Object.fromEntries(cells(l).map((value, i) => [header[i], value])),
		);
}

describe("buildReport", () => {
	it("always prints five rows per CLI and label source", () => {
		const { scores, markdown } = buildReport(input());

		expect(scores.map((r) => [r.provider, r.capability])).toEqual(
			["claude", "codex"].flatMap((cli) =>
				[
					"working",
					"explicit-waiting",
					"conversational-waiting",
					"ready",
					"failed",
				].map((capability) => [cli, capability]),
			),
		);
		expect(new Set(scores.map((r) => r.outcome))).toEqual(
			new Set(["insufficient evidence"]),
		);
		expect(table(markdown, "codex")).toHaveLength(5);

		const withModel = buildReport(
			input({ rows: [row({ labelSource: "model" })] }),
		);
		expect(withModel.scores).toHaveLength(20);
	});

	it("reports only the CLI that was asked for", () => {
		const meta = { ...input().meta, config: { cli: "codex" } };
		expect(
			new Set(buildReport(input({ meta })).scores.map((r) => r.provider)),
		).toEqual(new Set(["codex"]));
	});

	it("each row carries every required column", () => {
		const { markdown } = buildReport(input({ rows: [row()] }));

		expect(table(markdown, "claude")[0]).toEqual({
			CLI: "claude",
			Capability: "working",
			Variant: "candidate",
			Versions: "2.1.352",
			"Label source": "recording",
			Labelled: "40",
			Predicted: "0",
			TP: "0",
			FP: "0",
			Misses: "0",
			Abstentions: "0",
			Uncertain: "0",
			Unlabelled: "0",
			Unscored: "0",
			Coverage: "12.5 s",
			Precision: "n/a",
			Recall: "0%",
			"p95 delay": "n/a",
			"Timed matches": "0 of 0",
			Outcome: "below threshold",
		});
	});

	it("never rounds a ratio up", () => {
		const nearly = {
			...score,
			labelled: 100_000,
			predicted: 100_000,
			truePositives: 99_999,
			precision: 0.999_99,
			recall: 0.999_99,
		};
		const { markdown } = buildReport(input({ rows: [row({ score: nearly })] }));
		expect(table(markdown, "claude")[0]).toMatchObject({
			Precision: "99.99%",
			Recall: "99.99%",
		});
	});

	it("lists every missed case id", () => {
		const missedCaseIds = Array.from({ length: 37 }, (_, i) => `case-${i}#1`);
		const { markdown } = buildReport(
			input({ rows: [row({ score: { ...score, missedCaseIds } })] }),
		);
		for (const id of missedCaseIds) expect(markdown).toContain(id);
	});

	it("separates label sources and calls them proxies", () => {
		const { markdown } = buildReport(
			input({
				rows: [
					row({ labelSource: "model" }),
					row({ labelSource: "self-report" }),
				],
			}),
		);
		expect(markdown).toContain(
			"## Label source: model (proxy, not human-verified)",
		);
		expect(markdown).toContain(
			"## Label source: self-report (proxy, not human-verified)",
		);
		expect(markdown).not.toContain("recording (proxy");
	});

	it("lists a missing self-report baseline", () => {
		expect(buildReport(input()).markdown).toContain(
			"self-report: not recorded",
		);
		const present = buildReport(
			input({ rows: [row({ variant: "self-report" })] }),
		);
		expect(present.markdown).not.toContain("self-report: not recorded");
	});

	it("reports labelling, runtime and MCP tokens on separate lines", () => {
		const lines = buildReport(input({ labellingTokens: 1_234 })).markdown.split(
			"\n",
		);
		expect(lines).toContain("- Labelling: 1234");
		expect(lines).toContain("- Runtime detector: 0");
		expect(lines).toContain("- Remaining MCP calls: not measured");
	});

	it("lists limitations", () => {
		const limitations = [
			"missing frames",
			"timing gaps",
			"uncertain labels",
			"skipped sessions",
			"lifecycle-owned failures",
		];
		const { markdown } = buildReport(input({ limitations }));
		for (const limitation of limitations) {
			expect(markdown).toContain(`- ${limitation}`);
		}
	});

	it("prints the combined waits and the diagnostic tables apart", () => {
		const { markdown, scores } = buildReport(
			input({
				combinedWaits: { "claude candidate labelled": 7 },
				tables: [
					{
						title: "Scripted recordings",
						note: "Not evidence of accuracy.",
						columns: ["CLI", "Labelled"],
						rows: [["claude", 5]],
					},
				],
			}),
		);
		expect(markdown).toContain("- claude candidate labelled: 7");
		expect(markdown).toContain("## Scripted recordings");
		expect(markdown).toContain("Not evidence of accuracy.");
		expect(scores.every((r) => r.score.labelled === 0)).toBe(true);
	});

	it("agreement never affects the decision", () => {
		const outcomes = (agreement: number) =>
			buildReport(
				input({
					rows: [row()],
					meta: { ...input().meta, counts: { agreement } },
				}),
			).scores.map((r) => r.outcome);
		expect(outcomes(0)).toEqual(outcomes(1));
	});

	it("run metadata is complete", () => {
		const { markdown } = buildReport(input({ rows: [row()] }));
		for (const line of [
			"- Source revision: abc123",
			"- Corpus commit: def456",
			"- split: corpus",
			"- recordingCpus: 10",
			"- CLI versions: claude 2.1.352",
			"- claude sessions: 3",
		]) {
			expect(markdown.split("\n")).toContain(line);
		}
	});
});

function smallCorpus(): string {
	const root = corpusRoot();
	const working = screen("claude", "2-1-352-working-hook-userpromptsubmit");
	const prompt = screen(
		"claude",
		"2-1-352-waiting-hook-permissionrequest-bash",
	);
	const events = [
		label(500, "working", "driver.submit-prompt"),
		label(3_000, "waiting", "hook.PermissionRequest"),
		label(6_000, "done", "hook.Stop"),
		exit(9_000, 1),
	];
	const stored = {
		cols: working.cols,
		rows: working.rows,
		events,
		cast: [
			[1, "o", paint(working)],
			[3.5, "o", `${setTitle("claude")}${paint(prompt)}`],
		] as [number, "o", string][],
	};
	storeSession(root, { id: "real-1", ...stored });
	storeSession(root, { id: "scripted-1", tier: "scripted-model", ...stored });
	storeSession(root, { id: "broken", tier: null });
	writeFileSync(
		join(root, "manifest.json"),
		JSON.stringify({ sourceCommit: "feed123" }),
	);
	return root;
}

describe("evaluateCorpus", () => {
	const evaluate = (corpus: string) =>
		evaluateCorpus({ corpus, split: "corpus", provider: "claude" });

	it("scores real-model recordings and keeps the others apart", async () => {
		const result = await evaluate(smallCorpus());
		const { scores, markdown } = buildReport(result);
		const of = (capability: string, variant = "candidate") =>
			scores.find((r) => r.capability === capability && r.variant === variant)
				?.score;

		expect(result.meta.corpusCommit).toBe("feed123");
		expect(result.meta.config).toMatchObject({
			split: "corpus",
			cli: "claude",
			recordingCpus: 10,
		});
		expect(of("working")).toMatchObject({ labelled: 1, truePositives: 1 });
		expect(of("explicit-waiting")).toMatchObject({
			labelled: 1,
			truePositives: 1,
		});
		// The non-zero exit belongs to the lifecycle: counted, not scored.
		expect(of("failed")).toMatchObject({ labelled: 0 });
		expect(result.meta.counts["claude lifecycle-owned failures"]).toBe(1);
		expect(of("ready")).toMatchObject({ labelled: 0, uncertain: 1 });
		expect(
			scores
				.filter((r) => r.variant === "regex-shipped")
				.map((r) => r.capability),
		).toEqual(["working", "ready", "failed"]);
		expect(result.combinedWaits["claude candidate labelled"]).toBe(1);
		expect(result.combinedWaits["claude candidate matched"]).toBe(1);
		expect(markdown).toContain("not evidence of accuracy");
		expect(markdown).toContain("| broken | unknown recording tier |");
		expect(result.limitations.join("\n")).toContain("1 scripted-model");
	});

	it("says what was detected instead of a missed reference", async () => {
		const root = corpusRoot();
		storeSession(root, {
			events: [label(500, "failed", "hook.StopFailure")],
		});
		const { markdown } = buildReport(await evaluate(root));

		expect(markdown).toContain(
			"| claude | session-1#1 | failed | hook.StopFailure | held nothing |",
		);
	});

	it("two runs give byte-identical scores", async () => {
		const root = smallCorpus();
		const run = async () =>
			JSON.stringify(buildReport(await evaluate(root)).scores);
		expect(await run()).toBe(await run());
	});
});

describe("the app", () => {
	it("never reads a report", () => {
		const repo = join(__dirname, "../../../..");
		const sources = ["electron", "services", "shared", "src"].flatMap((dir) =>
			readdirSync(join(repo, dir), { recursive: true, withFileTypes: true })
				.filter((f) => f.isFile() && /\.tsx?$/.test(f.name))
				.map((f) => join(f.parentPath, f.name)),
		);
		expect(sources.length).toBeGreaterThan(100);
		for (const path of sources) {
			expect(readFileSync(path, "utf8"), path).not.toMatch(
				/MINIMUM_EVIDENCE|attention-eval\/reports/,
			);
		}
	});
});
