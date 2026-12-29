// @vitest-environment node
import { execFileSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { MINIMUM_EVIDENCE } from "../../../../scripts/attention-eval/lib/decide";
import { evaluateCorpus } from "../../../../scripts/attention-eval/lib/evaluate";
import { historyScore } from "../../../../scripts/attention-eval/lib/history";
import {
	liveInput,
	liveReferences,
	readCapture,
	readCaptureFiles,
} from "../../../../scripts/attention-eval/lib/live";
import {
	buildReport,
	mergeReports,
	type ReportInput,
	writeReport,
} from "../../../../scripts/attention-eval/lib/report";
import {
	type CapabilityScore,
	scoreCapability,
} from "../../../../scripts/attention-eval/lib/score";
import type { CaptureRecord } from "../../../../services/attention/shadow/capture-store";
import type { CandidateState } from "../../../../services/attention/types";
import type { AgentAttentionState } from "../../../../shared/models/agent-attention";
import type { ProcessSession } from "../../../../shared/models/process-session";
import {
	buildWorktreeAttentionDisplay,
	buildWorktreeProcessSummary,
} from "../../../../src/features/workspace/logic/sidebar-shell-summary";
import { claude, makeHome, uuid } from "./make-home";
import { corpusRoot, label, storeSession } from "./make-session";

const T1 = "11111111-1111-4111-8111-111111111111";
const T2 = "22222222-2222-4222-8222-222222222222";
// The app's worktree id is a path, so a report must never print it.
const WORKTREE = "/nowhere/someone/repo";
const NAMED = `${T1}:g1:t1`;

type Turn = {
	terminal?: string;
	turn?: number;
	generation?: number;
	provider?: "claude" | "codex";
};

function candidate(
	ts: number,
	state: CandidateState,
	o: Turn & { rule?: string } = {},
): CaptureRecord {
	return {
		type: "candidate",
		ts,
		terminalSessionId: o.terminal ?? T1,
		worktreeId: WORKTREE,
		provider: o.provider ?? "claude",
		state,
		rule: o.rule ?? "claude.spinner",
		since: ts,
		emittedAt: ts,
		generation: o.generation ?? 1,
		turn: o.turn ?? 1,
	};
}

function report(
	ts: number,
	state: string,
	o: Turn & { startedAt?: number } = {},
): CaptureRecord {
	return {
		type: "report",
		ts,
		worktreeId: WORKTREE,
		state,
		attribution: {
			kind: "confirmed",
			terminalSessionId: o.terminal ?? T1,
			provider: o.provider ?? "claude",
			conversationId: uuid(9),
			generation: o.generation ?? 1,
			turn: o.turn ?? 1,
			turnStartedAt: o.startedAt ?? 100,
		},
	};
}

const ambiguous = (ts: number): CaptureRecord => ({
	type: "report",
	ts,
	worktreeId: WORKTREE,
	state: "ready",
	attribution: { kind: "ambiguous", reason: "several-agents" },
});

/** Older than every turn, so none of them counts as cut off. */
const START: CaptureRecord = candidate(50, "idle", { turn: 0 });

const lines = (records: readonly CaptureRecord[]) =>
	records.map((r) => `${JSON.stringify(r)}\n`).join("");

const tmp = () => mkdtempSync(join(tmpdir(), "live-"));

const ids = (n: number) => Array.from({ length: n }, (_, k) => `case-${k}`);

function capture(records: readonly CaptureRecord[]): string {
	const dir = tmp();
	writeFileSync(join(dir, "events-2026-03-10.1.jsonl"), lines(records));
	return dir;
}

function rowsOf(records: readonly CaptureRecord[]) {
	const input = liveInput(capture(records));
	const { scores, markdown } = buildReport(input);
	const row = (capability: string, provider = "claude") => {
		const found = scores.find(
			(r) => r.capability === capability && r.provider === provider,
		);
		if (!found) throw new Error(`no row ${provider} ${capability}`);
		return found.score;
	};
	return { input, scores, markdown, row };
}

describe("readCapture", () => {
	it("reads a folder whose last line is torn", () => {
		const dir = capture([START]);
		writeFileSync(
			join(dir, "events-2026-03-10.2.jsonl"),
			`${lines([report(200, "ready")])}{"type":"candidate","ts":3`,
		);
		expect(readCapture(dir)).toEqual([START, report(200, "ready")]);
		expect(readCaptureFiles(dir).skippedLines).toBe(1);
		expect(liveInput(dir).limitations.join("\n")).toContain("1 line");
	});

	it("skips and counts lines the store does not write", () => {
		const dir = tmp();
		const foreign = [
			"not json",
			"null",
			'{"type":"other","ts":1}',
			'{"type":"shown","ts":1}',
			// What is printed must be a word, never a sentence or a path.
			JSON.stringify({
				type: "shown",
				ts: 1,
				worktreeId: WORKTREE,
				state: "a sentence from a screen",
				source: "session",
			}),
			// The app shows only the states and sources it knows; "waiting" and
			// "mcp" are words of the reports behind them.
			...[
				{ state: "Zebra", source: "session" },
				{ state: "ready", source: "Zebra" },
				{ state: "waiting", source: "session" },
				{ state: "ready", source: "mcp" },
			].map((shown) =>
				JSON.stringify({
					type: "shown",
					ts: 1,
					worktreeId: WORKTREE,
					...shown,
				}),
			),
		];
		writeFileSync(
			join(dir, "events-2026-03-10.1.jsonl"),
			`${foreign.join("\n")}\n\n${lines([START])}`,
		);
		expect(readCaptureFiles(dir)).toEqual({
			records: [START],
			skippedLines: foreign.length,
		});
	});

	it("reads every state the sidebar can show", () => {
		const now = 1_000_000;
		const shown = (
			reported: AgentAttentionState | null,
			process: Partial<ProcessSession> | null,
		) => {
			const { state, source } = buildWorktreeAttentionDisplay({
				sessionAgentAttentionReasons: reported
					? {
							mcp: {
								state: reported,
								source: "mcp",
								summary: "",
								nextAction: null,
								reportedAt: now,
							},
						}
					: {},
				processSummary: buildWorktreeProcessSummary(
					process
						? [
								{
									id: "p",
									label: "claude",
									status: "running",
									attentionState: "idle",
									lastActivityAt: now,
									lastOutputPreview: null,
									exitCode: null,
									...process,
								},
							]
						: [],
					now,
				),
				now,
			});
			return { state, source };
		};
		const displays = [
			shown(null, null),
			shown("active", null),
			shown("ready", null),
			shown("waiting", null),
			shown("failed", null),
			shown(null, {}),
			shown(null, { attentionState: "actionRequired" }),
			shown(null, { status: "exited", exitCode: 3 }),
			// The shadow's words for a worktree that shows nothing.
			{ state: "none", source: "none" },
		];
		const records = displays.map(
			(display, i): CaptureRecord => ({
				type: "shown",
				ts: i,
				worktreeId: WORKTREE,
				...display,
			}),
		);
		expect(displays.map((d) => `${d.state}/${d.source}`)).toEqual([
			"idle/process",
			"active/session",
			"ready/session",
			"actionRequired/session",
			"actionRequired/session",
			"active/process",
			"actionRequired/process",
			"exited/process",
			"none/none",
		]);
		expect(readCaptureFiles(capture(records))).toEqual({
			records,
			skippedLines: 0,
		});
	});

	it("reads only the store's own files, oldest first", () => {
		const dir = tmp();
		const at = (name: string, ts: number) =>
			writeFileSync(join(dir, name), lines([candidate(ts, "working")]));
		at("events-2026-03-10.10.jsonl", 3);
		at("events-2026-03-10.9.jsonl", 2);
		at("events-2026-03-09.11.jsonl", 1);
		at("events-2026-03-11.1.jsonl", 4);
		at("events-2026-03-08.1.jsonl.bak", 9);
		at("events-mine.jsonl", 9);
		at("target", 9);
		symlinkSync(join(dir, "target"), join(dir, "events-2026-03-12.1.jsonl"));
		mkdirSync(join(dir, "events-2026-03-12.2.jsonl"));
		// A writer holds this; reading it could drop the writer's lock.
		mkdirSync(join(dir, "writer.lock"));
		expect(readCapture(dir).map((r) => r.ts)).toEqual([1, 2, 3, 4]);
	});

	it.each([
		["a folder that is not there", () => join(tmp(), "gone")],
		["an empty folder", tmp],
		[
			"a folder with no readable record",
			() => {
				const dir = tmp();
				writeFileSync(join(dir, "events-2026-03-10.1.jsonl"), "torn");
				return dir;
			},
		],
	])("refuses %s", (_, dir) => {
		expect(() => liveInput(dir())).toThrow(/no capture records/);
	});
});

describe("liveReferences", () => {
	it("only a confirmed report becomes a reference", () => {
		const candidates = [START, candidate(150, "ready")];
		const without = liveReferences([...candidates, ambiguous(200)]);
		expect(without.references).toEqual([]);
		expect(without.unassociated).toEqual({ "several-agents": 1 });

		const found = liveReferences([...candidates, report(200, "ready")]);
		expect(found.references).toEqual([
			{
				caseId: NAMED,
				sessionId: NAMED,
				turn: 1,
				capability: "ready",
				startMs: null,
				endMs: null,
				onset: "unreliable",
			},
		]);
		expect(found.unassociated).toEqual({});
	});

	it("names each state, and a wait only in the combined waits", () => {
		const found = liveReferences([
			START,
			report(200, "active"),
			report(210, "waiting"),
			report(220, "failed"),
		]);
		expect(found.references.map((r) => r.capability)).toEqual([
			"working",
			"failed",
		]);
		expect(found.combinedWaits).toBe(1);
	});

	it("counts a repeated report of one state once", () => {
		const found = liveReferences([
			START,
			report(200, "active"),
			report(210, "active"),
			report(220, "waiting"),
			report(230, "waiting"),
			report(240, "active"),
		]);
		expect(found.references.map((r) => r.capability)).toEqual([
			"working",
			"working",
		]);
		expect(found.combinedWaits).toBe(1);
	});

	it("counts gaps and dropped records", () => {
		const gap = (kind: "missing-frame" | "late-wake"): CaptureRecord => ({
			type: "gap",
			ts: 60,
			terminalSessionId: T1,
			kind,
			lateMs: 1_500,
		});
		const records: CaptureRecord[] = [
			START,
			gap("missing-frame"),
			gap("late-wake"),
			gap("late-wake"),
			{ type: "dropped", ts: 70, count: 3 },
			{ type: "dropped", ts: 80, count: 4 },
		];
		expect(liveReferences(records)).toMatchObject({
			missingFrames: 1,
			gaps: 2,
			dropped: 7,
		});
		const text = liveInput(capture(records)).limitations.join("\n");
		expect(text).toContain("1 missing frame");
		expect(text).toContain("2 late wakes");
		expect(text).toContain("7 records were dropped");
	});
});

describe("live report", () => {
	it("a turn older than the oldest retained record is truncated, not a miss", () => {
		const records = [
			candidate(150, "ready"),
			report(200, "ready", { startedAt: 100 }),
			report(210, "waiting", { startedAt: 100 }),
			candidate(300, "working", { turn: 2 }),
			report(310, "active", { turn: 2, startedAt: 300 }),
		];
		expect(liveReferences(records).truncated).toBe(2);
		const { row, input } = rowsOf(records);
		expect(row("ready")).toMatchObject({
			labelled: 0,
			predicted: 0,
			misses: 0,
			unlabelled: 0,
			missedCaseIds: [],
		});
		expect(row("working")).toMatchObject({ labelled: 1, truePositives: 1 });
		expect(input.limitations.join("\n")).toContain("2 confirmed reports");
	});

	it("live evidence never yields a latency", () => {
		const records = [
			START,
			candidate(110, "working"),
			report(120, "active"),
			candidate(130, "ready", { rule: "intent.completion" }),
			report(140, "ready"),
			// A missed turn, which would put a judged row below threshold.
			report(150, "ready", { turn: 2 }),
		];
		expect(liveReferences(records).references.map((r) => r.onset)).toEqual([
			"unreliable",
			"unreliable",
			"unreliable",
		]);
		const { scores, row } = rowsOf(records);
		expect(row("ready")).toMatchObject({ truePositives: 1, labelled: 2 });
		for (const r of scores) {
			expect(r.score.p95DelayMs).toBeNull();
			expect(r.score.timedMatches).toBe(0);
			expect(r.outcome).toBe("insufficient evidence");
			expect(r.labelSource).toBe("self-report");
			expect(r.variant).toBe("candidate");
		}
	});

	it("calls no working or prompt claim wrong, and gives working no precision", () => {
		// The turn asked twice and worked three times; it reported once of each.
		const { row, markdown } = rowsOf([
			START,
			candidate(110, "working"),
			report(115, "active"),
			candidate(120, "explicit-waiting"),
			candidate(130, "working"),
			candidate(140, "explicit-waiting"),
			candidate(150, "working"),
			report(160, "ready"),
			candidate(170, "ready"),
		]);
		expect(row("working")).toMatchObject({
			predicted: 1,
			truePositives: 1,
			falsePositives: 0,
			unscoredPredictions: 2,
			precision: null,
			recall: 1,
		});
		expect(row("explicit-waiting")).toMatchObject({
			predicted: 0,
			falsePositives: 0,
			unscoredPredictions: 2,
		});
		expect(markdown).toMatch(/\| claude \| working .*\| 100% \|.*\| 0 of 1 \|/);
		expect(markdown).toMatch(/\| claude \| working [^\n]*\| n\/a \| 100% \|/);
	});

	it.each([
		["ready", "conversational-waiting", "conversational-waiting", 1],
		["ready", "failed", "failed", 1],
		["waiting", "ready", "ready", 1],
		["waiting", "failed", "failed", 1],
		["failed", "ready", "ready", 1],
		["active", "ready", "ready", 0],
		["active", "conversational-waiting", "conversational-waiting", 0],
	] as const)(
		"a turn last reported %s makes a %s claim wrong: %s %i",
		(state, claim, capability, wrong) => {
			const { row } = rowsOf([
				START,
				report(110, state),
				candidate(120, claim),
			]);
			expect(row(capability).falsePositives).toBe(wrong);
			expect(row(capability).unscoredPredictions).toBe(1 - wrong);
		},
	);

	it("takes the last report by its time, not by its place in the file", () => {
		// An attributed report is written once its call is found.
		const { row } = rowsOf([
			START,
			report(130, "ready"),
			report(120, "waiting"),
			candidate(140, "conversational-waiting"),
		]);
		expect(row("conversational-waiting").falsePositives).toBe(1);
	});

	it("counts a second announcement of one turn end as an extra prediction", () => {
		const { row } = rowsOf([
			START,
			report(110, "ready"),
			candidate(120, "ready"),
			candidate(130, "unknown", { rule: "screen.withdrawn" }),
			candidate(140, "ready"),
		]);
		expect(row("ready")).toMatchObject({
			predicted: 2,
			truePositives: 1,
			falsePositives: 1,
		});
	});

	it("counts a missed turn by its name, and an unreported one as unlabelled", () => {
		const { row } = rowsOf([
			START,
			candidate(110, "unknown", { rule: "turn-end.unverified" }),
			report(120, "ready"),
			candidate(130, "ready", { turn: 2 }),
			candidate(140, "working", { terminal: T2, generation: 3, turn: 1 }),
		]);
		expect(row("ready")).toMatchObject({
			labelled: 1,
			misses: 1,
			abstentions: 1,
			unlabelled: 2,
			unscoredPredictions: 1,
			missedCaseIds: [NAMED],
		});
	});

	it("keeps two terminals, generations and CLIs apart", () => {
		const { row } = rowsOf([
			START,
			report(110, "ready"),
			candidate(120, "ready", { terminal: T2 }),
			candidate(130, "ready", { generation: 2 }),
			report(140, "ready", { terminal: T2, turn: 2, provider: "codex" }),
			candidate(150, "ready", { terminal: T2, turn: 2, provider: "codex" }),
		]);
		expect(row("ready")).toMatchObject({ labelled: 1, truePositives: 0 });
		expect(row("ready", "codex")).toMatchObject({
			labelled: 1,
			truePositives: 1,
		});
	});

	it("scores the combined waits like the historical ones", () => {
		const { input } = rowsOf([
			START,
			report(110, "waiting"),
			candidate(120, "explicit-waiting"),
			candidate(130, "working"),
			candidate(140, "explicit-waiting"),
			candidate(200, "conversational-waiting", { turn: 2 }),
			report(210, "ready", { turn: 2 }),
			report(220, "waiting", { turn: 3 }),
		]);
		expect(input.combinedWaits).toMatchObject({
			"claude candidate labelled": 2,
			"claude candidate predicted": 2,
			"claude candidate matched": 1,
			"claude candidate false positives": 1,
			"claude candidate missed": 1,
		});
	});

	it("names the reported waits it missed, by terminal and turn", async () => {
		const root = tmp();
		const { markdown } = await writeReport(
			join(root, "live"),
			liveInput(
				capture([
					START,
					report(110, "waiting"),
					candidate(120, "conversational-waiting"),
					report(220, "waiting", { turn: 3 }),
					report(230, "waiting", { terminal: T2, provider: "codex" }),
				]),
			),
		);
		const json = JSON.parse(
			readFileSync(join(root, "live", "report.json"), "utf8"),
		) as ReportInput;
		const missed = [
			["claude", `${T1}:g1:t3`],
			["codex", `${T2}:g1:t1`],
		];

		expect(
			json.tables?.find((t) => t.title === "Combined waits: missed cases")
				?.rows,
		).toEqual(missed);
		const merged = mergeReports({ in: root, out: tmp() }).markdown;
		for (const text of [markdown, merged]) {
			for (const row of missed)
				expect(text).toContain(`| ${row.join(" | ")} |`);
			expect(text).not.toContain(NAMED);
		}
	});

	it("gives a question after a prompt the match of the reported wait", () => {
		const { input } = rowsOf([
			START,
			report(110, "waiting"),
			candidate(120, "explicit-waiting"),
			candidate(130, "working"),
			candidate(140, "conversational-waiting"),
		]);
		expect(input.combinedWaits).toMatchObject({
			"claude candidate labelled": 1,
			"claude candidate predicted": 1,
			"claude candidate matched": 1,
			"claude candidate false positives": 0,
		});
	});

	it("counts a second question of one turn as an extra prediction", () => {
		const { input } = rowsOf([
			START,
			report(110, "waiting"),
			candidate(120, "explicit-waiting"),
			candidate(130, "conversational-waiting"),
			candidate(140, "unknown", { rule: "screen.withdrawn" }),
			candidate(150, "conversational-waiting"),
		]);
		expect(input.combinedWaits).toMatchObject({
			"claude candidate predicted": 2,
			"claude candidate matched": 1,
			"claude candidate false positives": 1,
		});
	});

	it("gives conversational waiting no precision, and says why", () => {
		// A right question reported as `waiting` is never scored.
		const { row, markdown, input } = rowsOf([
			START,
			report(110, "waiting"),
			candidate(120, "conversational-waiting"),
			report(130, "ready", { turn: 2 }),
			candidate(140, "conversational-waiting", { turn: 2 }),
		]);
		expect(row("conversational-waiting")).toMatchObject({
			predicted: 1,
			falsePositives: 1,
			precision: null,
		});
		expect(markdown).toMatch(
			/\| claude \| conversational-waiting [^\n]*\| n\/a \| n\/a \|/,
		);
		expect(input.limitations.join("\n")).toContain(
			"Right claims of conversational waiting cannot be scored",
		);
	});

	it("gives no hit to a claim the turn's last report denies", () => {
		const { row } = rowsOf([
			START,
			report(110, "ready"),
			report(120, "waiting"),
			candidate(130, "ready"),
		]);
		expect(row("ready")).toMatchObject({
			labelled: 1,
			predicted: 1,
			truePositives: 0,
			falsePositives: 1,
			misses: 1,
			abstentions: 0,
		});
	});

	it("does not date the oldest record by a report written late", () => {
		const records = [
			candidate(150, "ready"),
			report(60, "active", { turn: 2, startedAt: 200 }),
			report(200, "ready", { startedAt: 100 }),
		];
		expect(liveReferences(records).truncated).toBe(1);
	});

	it("counts what the app showed, and prints no worktree path", () => {
		const shown = (state: string): CaptureRecord => ({
			type: "shown",
			ts: 60,
			worktreeId: WORKTREE,
			state,
			source: "session",
		});
		const { markdown, input } = rowsOf([
			START,
			shown("active"),
			shown("active"),
			shown("ready"),
			report(110, "ready"),
			ambiguous(120),
		]);
		expect(markdown).toContain("| active | session | 2 |");
		expect(markdown).toContain("| ready | session | 1 |");
		expect(markdown).toContain("| several-agents | 1 |");
		expect(`${markdown}${JSON.stringify(input)}`).not.toContain("someone");
	});
});

describe("mergeReports", () => {
	/** A replay report as the tool writes one, with a row of its own. */
	function replayInput(): ReportInput {
		return {
			meta: {
				sourceRevision: "abc123",
				corpusCommit: "def456",
				config: { split: "corpus" },
				counts: {},
			},
			rows: [
				{
					provider: "claude",
					capability: "ready",
					variant: "candidate",
					labelSource: "recording",
					cliVersions: ["2.1.352"],
					score: scoreCapability({
						capability: "ready",
						references: [],
						entries: [],
						labelled: [],
						uncertain: 7,
						unlabelled: 0,
					}),
				},
			],
			combinedWaits: {},
			limitations: ["A limitation of the replay."],
			labellingTokens: 0,
			tables: [
				{
					title: "Skipped sessions",
					note: "",
					columns: ["Session", "Reason"],
					rows: [["case-1", "no cast"]],
				},
			],
		};
	}

	async function inputFolder() {
		const root = tmp();
		await writeReport(join(root, "replay"), replayInput());
		const home = makeHome();
		claude(home, uuid(1), [{ reply: "The fix is done.", report: "ready" }]);
		const file = join(home, "split.json");
		writeFileSync(
			file,
			JSON.stringify({
				seed: 3,
				createdAt: new Date().toISOString(),
				tuning: [],
				evaluation: [`claude:${uuid(1)}`],
			}),
		);
		await historyScore({ home, file, out: join(root, "nested", "history") });
		await writeReport(
			join(root, "live"),
			liveInput(
				capture([START, report(110, "ready"), candidate(120, "ready")]),
			),
		);
		return root;
	}

	const cells = (markdown: string) =>
		markdown
			.split("\n")
			.filter((line) => line.startsWith("| claude | ready | candidate |"))
			.map((line) => line.split("|").map((c) => c.trim()));

	it("report merges replay, history and live rows without pooling them", async () => {
		const root = await inputFolder();
		const out = join(root, "merged");
		const { markdown, skipped } = mergeReports({ in: root, out });
		expect(skipped).toEqual([]);
		const rows = cells(markdown);
		// Sorted by label source, then folder.
		expect(rows.map((r) => [r[1], r[2], r[5], r.at(-2)])).toEqual([
			["claude", "ready", "recording", "replay"],
			["claude", "ready", "self-report", "live"],
			["claude", "ready", "self-report", "nested/history"],
		]);
		// One labelled reply each, not two added up.
		expect(rows.map((r) => r[6])).toEqual(["0", "1", "1"]);
		expect(markdown).toContain("No capability is promoted");
		const section = (folder: string) =>
			markdown.split(`## Folder: ${folder}\n`)[1]?.split("\n## ")[0] ?? "";
		expect(section("replay")).toContain("A limitation of the replay.");
		expect(section("replay")).toContain("| case-1 | no cast |");
		expect(section("live")).not.toContain("A limitation of the replay.");
		expect(section("live")).toContain("Self-reports are");
	});

	it("names the waits and turn ends a replay or a history missed", async () => {
		const root = tmp();
		const corpus = corpusRoot();
		storeSession(corpus, {
			events: [
				label(500, "waiting", "hook.PermissionRequest"),
				label(2_000, "working", "driver.submit-prompt"),
				label(4_000, "done", "hook.Stop"),
			],
		});
		await writeReport(
			join(root, "replay"),
			await evaluateCorpus({ corpus, split: "corpus", provider: "claude" }),
		);
		const home = makeHome();
		claude(home, uuid(1), [{ reply: "The fix is done.", report: "waiting" }]);
		const file = join(home, "split.json");
		writeFileSync(
			file,
			JSON.stringify({
				seed: 3,
				createdAt: new Date().toISOString(),
				tuning: [],
				evaluation: [`claude:${uuid(1)}`],
			}),
		);
		await historyScore({ home, file, out: join(root, "history") });

		const { markdown } = mergeReports({ in: root, out: tmp() });

		const session = "claude/2.1.352/session-1";
		const lines = markdown.split("\n");
		expect(lines).toContain(
			`| claude | real-model | candidate | ${session}#1 |`,
		);
		expect(lines).toContain(`| claude | candidate | ${session}#3 |`);
		expect(lines).toContainEqual(
			expect.stringMatching(/^\| claude \| claude-[0-9a-f]{12}-t1 \|$/),
		);
	});

	it("refuses an out folder that holds another command's report", async () => {
		const root = tmp();
		await writeReport(join(root, "good"), replayInput());
		const out = join(root, "out");
		await writeReport(out, replayInput());
		expect(() => mergeReports({ in: root, out })).toThrow(
			/already holds a report\.json/,
		);
	});

	it("writes a report through no link", async () => {
		const [repo, elsewhere] = [tmp(), tmp()];
		mkdirSync(join(repo, ".git"));
		for (const [dir, refused] of [
			[repo, true],
			[elsewhere, false],
		] as const) {
			for (const name of ["report.json", "report.md"]) {
				const out = tmp();
				writeFileSync(join(dir, name), "mine");
				symlinkSync(join(dir, name), join(out, name));

				const written = writeReport(out, replayInput());

				if (refused)
					await expect(written).rejects.toThrow(/inside a Git worktree/);
				else await written;
				expect(readFileSync(join(dir, name), "utf8")).toBe("mine");
			}
		}
	});

	/** What a merge makes of stored rows; each starts out as 500 timed hits. */
	async function mergedOutcomes(
		rows: {
			labelSource?: string;
			outcome: string;
			score?: Partial<CapabilityScore>;
		}[],
	) {
		const root = tmp();
		await writeReport(join(root, "a"), replayInput());
		const file = join(root, "a", "report.json");
		const stored = JSON.parse(readFileSync(file, "utf8"));
		const row = stored.scores.find(
			(s: { capability: string }) => s.capability === "ready",
		);
		const perfect = {
			...row.score,
			...{ labelled: 500, predicted: 500, truePositives: 500 },
			...{ precision: 1, recall: 1, p95DelayMs: 900, timedMatches: 500 },
		};
		stored.scores = rows.map(({ score, ...r }) => ({
			...row,
			...r,
			score: { ...perfect, ...score },
		}));
		writeFileSync(file, JSON.stringify(stored));
		const { markdown, skipped } = mergeReports({ in: root, out: tmp() });
		return { outcomes: cells(markdown).map((r) => r.at(-3)), skipped };
	}

	/** Nothing was measured, but the counts agree with each other. */
	const EMPTY = {
		...{ labelled: 0, predicted: 0, truePositives: 0, timedMatches: 0 },
		...{ precision: null, recall: null, p95DelayMs: null },
	};

	it("believes no stored eligible that today's rule would not give", async () => {
		const { outcomes } = await mergedOutcomes([
			// No minimum has been agreed, so nothing can be eligible.
			{ outcome: "eligible" },
			{ outcome: "eligible", score: EMPTY },
			{
				outcome: "eligible",
				score: { labelled: 600, misses: 100, missedCaseIds: ids(100) },
			},
			{ labelSource: "self-report", outcome: "eligible" },
			{ labelSource: "model", outcome: "eligible" },
			{ labelSource: "model", outcome: "below threshold" },
		]);
		expect(outcomes).toEqual([
			"insufficient evidence",
			"insufficient evidence",
			"below threshold",
			"insufficient evidence",
			"insufficient evidence",
			"below threshold",
		]);
	});

	it("never raises a stored outcome, whatever minimum is agreed", async () => {
		MINIMUM_EVIDENCE.claude = { ready: 500 };
		try {
			const { outcomes } = await mergedOutcomes([
				{ outcome: "eligible" },
				{ outcome: "insufficient evidence" },
				{ outcome: "below threshold" },
				{ outcome: "eligible", score: { p95DelayMs: 2_000 } },
				{ outcome: "eligible", score: EMPTY },
				{ labelSource: "model", outcome: "eligible" },
			]);
			expect(outcomes).toEqual([
				"eligible",
				"insufficient evidence",
				"below threshold",
				"below threshold",
				"insufficient evidence",
				"insufficient evidence",
			]);
		} finally {
			delete MINIMUM_EVIDENCE.claude;
		}
	});

	it.each([
		["hits and misses that are not the labelled", { misses: 40 }],
		["hits and false ones that are not the predicted", { falsePositives: 9 }],
		["hits with no word on their timing", { timedMatches: 0 }],
		[
			"misses without their IDs",
			{ labelled: 501, misses: 1, missedCaseIds: [] },
		],
		["a count below zero", { labelled: 499, misses: -1, missedCaseIds: [] }],
	])("skips a report with %s", async (_, score) => {
		await expect(
			mergedOutcomes([{ outcome: "eligible", score }]),
		).rejects.toThrow(/no report\.json of this tool/);
	});

	it("names and skips a folder it cannot list", async () => {
		const root = tmp();
		await writeReport(join(root, "good"), replayInput());
		const closed = join(root, "closed");
		mkdirSync(closed, 0o000);
		try {
			const { markdown, skipped } = mergeReports({ in: root, out: tmp() });
			expect(skipped).toEqual([
				{ folder: "closed", reason: "cannot be listed" },
			]);
			expect(markdown).toContain("- closed: cannot be listed");
		} finally {
			chmodSync(closed, 0o700);
		}
	});

	it("keeps a folder name with a bar in one cell", async () => {
		const root = tmp();
		await writeReport(join(root, "a|b"), replayInput());
		const { markdown } = mergeReports({ in: root, out: tmp() });
		expect(markdown).toContain("| a\\|b |");
	});

	it("names and skips what is not a report", async () => {
		const root = tmp();
		await writeReport(join(root, "good"), replayInput());
		for (const [folder, text] of [
			["torn", '{"meta":'],
			["other", '{"name":"someone else\'s report"}'],
		]) {
			mkdirSync(join(root, folder));
			writeFileSync(join(root, folder, "report.json"), text);
		}
		symlinkSync(root, join(root, "loop"));
		const { markdown, skipped } = mergeReports({ in: root, out: tmp() });
		expect(skipped.map((s) => s.folder)).toEqual(["other", "torn"]);
		expect(markdown).toContain("- other: not a report of this tool");
		expect(markdown).toContain("- torn: damaged");
		expect(cells(markdown).map((r) => r.at(-2))).toEqual(["good"]);
	});

	it.each([
		["a folder that is not there", () => join(tmp(), "gone")],
		["a folder with no report", tmp],
	])("refuses %s", (_, dir) => {
		expect(() => mergeReports({ in: dir(), out: tmp() })).toThrow(
			/no report\.json/,
		);
	});
});

describe("attention:eval live and report", () => {
	const run = (...args: string[]) =>
		execFileSync(
			"node_modules/.bin/tsx",
			[
				"--tsconfig",
				"scripts/tsconfig.tsx.json",
				"scripts/attention-eval/cli.ts",
				...args,
			],
			{ encoding: "utf8", stdio: "pipe" },
		);

	it("writes both reports, and neither inside a Git worktree", () => {
		const dir = capture([START, report(110, "ready")]);
		const root = tmp();
		const live = join(root, "live");
		expect(run("live", "--capture", dir, "--out", live)).toContain(
			join(live, "report.md"),
		);
		expect(
			JSON.parse(readFileSync(join(live, "report.json"), "utf8")).scores,
		).toHaveLength(10);
		const merged = join(root, "merged");
		mkdirSync(merged);
		const mine = join(tmp(), "mine.md");
		writeFileSync(mine, "mine");
		symlinkSync(mine, join(merged, "report.md"));
		expect(run("report", "--in", root, "--out", merged)).toContain(
			join(merged, "report.md"),
		);
		expect(readFileSync(mine, "utf8")).toBe("mine");
		expect(readFileSync(join(merged, "report.md"), "utf8")).toContain("live");
		expect(existsSync(join(merged, "report.json"))).toBe(false);

		const repo = tmp();
		mkdirSync(join(repo, ".git"));
		const inside = join(repo, "out");
		expect(() => run("live", "--capture", dir, "--out", inside)).toThrow(
			/inside a Git worktree/,
		);
		expect(() => run("report", "--in", root, "--out", inside)).toThrow(
			/inside a Git worktree/,
		);
		expect(existsSync(inside)).toBe(false);
		expect(() => run("live", "--capture", dir)).toThrow(/usage: live/);
		expect(() => run("report", "--out", merged)).toThrow(/usage: report/);
		expect(() => run("live", "--capture", tmp(), "--out", live)).toThrow(
			/no capture records/,
		);
	}, 60_000);
});
