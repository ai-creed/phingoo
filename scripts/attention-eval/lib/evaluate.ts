// Replays recordings and gathers what the report needs: reference events from
// the recorder's labels, and what each detector said about the same sessions.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { SAMPLE_INTERVAL_MS } from "../../../services/attention/candidate-tracker.js";
import { readerFor } from "../../../services/attention/screen/index.js";
import type { AttentionProvider } from "../../../services/attention/types.js";
import { OUTPUT_BATCH_WINDOW_MS, regexEntries } from "./baselines.js";
import {
	loadCorpus,
	type RecordedSession,
	RECORDING_HOST_CPUS,
	type Split,
	type Tier,
} from "./corpus.js";
import { deriveLabels, type LabelledSpan } from "./labels.js";
import { type PredictedEntry, replaySession } from "./replay.js";
import {
	CAPABILITIES,
	percent,
	PROVIDERS,
	type ReportInput,
	type ReportRow,
	type ReportTable,
} from "./report.js";
import {
	type Capability,
	type CapabilityScore,
	type ReferenceEvent,
	saidDuring,
	scoreCapability,
	timeAgreement,
} from "./score.js";

type Variant = "candidate" | "regex-shipped" | "regex-last-only";

type Replayed = {
	session: RecordedSession;
	spans: LabelledSpan[];
	problems: number;
	entries: Record<Variant, PredictedEntry[]>;
};

/** The regex detector does not tell the two kinds of wait apart, or rank them. */
const VARIANT_CAPABILITIES: Record<Variant, readonly Capability[]> = {
	candidate: CAPABILITIES,
	"regex-shipped": ["working", "ready", "failed"],
	"regex-last-only": ["working", "ready", "failed"],
};
const VARIANTS = Object.keys(VARIANT_CAPABILITIES) as Variant[];

/** `done` cannot say which of these two a finished turn was. */
const UNSEPARATED: readonly Capability[] = ["conversational-waiting", "ready"];

/** A `done` label of one of these says something else than that a turn ended. */
const NOT_A_TURN_END: ReadonlySet<string> = new Set([
	"exit",
	"hook.SessionStart",
	"hook.SessionEnd",
	"hook.PostCompact",
	"driver.answered-startup-dialog",
]);

const lifecycleFailure = (s: LabelledSpan) =>
	s.state === "failed" && s.basis === "exit";

const isBusy = (s: LabelledSpan) =>
	s.state === "working" || s.state === "waiting" || s.state === "failed";

const capabilityOf = (span: LabelledSpan): Capability | null => {
	if (span.state === "working") return "working";
	if (span.state === "waiting") return "explicit-waiting";
	if (span.state === "failed" && !lifecycleFailure(span)) return "failed";
	return null;
};

type Span = { sessionId: string; index: number } & LabelledSpan;

function spansOf(runs: readonly Replayed[]): Span[] {
	return runs.flatMap(({ session, spans }) =>
		spans.map((span, index) => ({ ...span, sessionId: session.id, index })),
	);
}

/** The position in the timeline serves as the turn: it never changes. */
function reference(span: Span, capability: Capability): ReferenceEvent {
	return {
		caseId: `${span.sessionId}#${span.index}`,
		sessionId: span.sessionId,
		turn: span.index,
		capability,
		startMs: span.startMs,
		endMs: span.endMs,
		onset: span.basis.startsWith("screen.") ? "unreliable" : "reliable",
	};
}

const turnEnds = (runs: readonly Replayed[]) =>
	runs.flatMap((run) =>
		spansOf([run]).filter((span, i, spans) => {
			const before = spans[i - 1]?.state;
			return (
				span.state === "done" &&
				!NOT_A_TURN_END.has(span.basis) &&
				(before === "working" || before === "waiting")
			);
		}),
	);

function labelledFor(spans: readonly Span[], capability: Capability): Span[] {
	// `done` cannot say whether such a claim is right; a busy label says it is not.
	if (UNSEPARATED.includes(capability)) return spans.filter(isBusy);
	return spans.filter(
		(s) =>
			s.state !== "unknown" &&
			!(capability === "failed" && lifecycleFailure(s)),
	);
}

function score(
	runs: readonly Replayed[],
	variant: Variant,
	capability: Capability,
): CapabilityScore {
	const spans = spansOf(runs);
	return scoreCapability({
		capability,
		references: spans.flatMap((s) => {
			const of = capabilityOf(s);
			return of ? [reference(s, of)] : [];
		}),
		entries: runs.flatMap((r) => r.entries[variant]),
		labelled: labelledFor(spans, capability),
		uncertain: UNSEPARATED.includes(capability) ? turnEnds(runs).length : 0,
		unlabelled: spans.filter((s) => s.state === "unknown").length,
	});
}

function combinedWaits(runs: readonly Replayed[], variant: Variant) {
	const spans = spansOf(runs);
	return scoreCapability({
		capability: "explicit-waiting",
		references: spans
			.filter((s) => s.state === "waiting")
			.map((s) => reference(s, "explicit-waiting")),
		entries: runs
			.flatMap((r) => r.entries[variant])
			.map((e) =>
				e.capability === "waiting" || e.capability === "conversational-waiting"
					? { ...e, capability: "explicit-waiting" as const }
					: e,
			),
		labelled: spans.filter((s) => s.state !== "unknown"),
		uncertain: 0,
		unlabelled: 0,
	});
}

/** What can still be said about `ready` and `conversational-waiting`. */
function turnEndRow(
	provider: AttentionProvider,
	runs: readonly Replayed[],
	variant: Variant,
): { row: (string | number)[]; missedCaseIds: string[] } {
	const announces: PredictedEntry["capability"] =
		variant === "candidate" ? "turn-end" : "ready";
	const entries = runs.flatMap((r) => r.entries[variant]);
	const ends = turnEnds(runs).map((span) => reference(span, "ready"));
	const missedCaseIds = ends
		.filter(
			(end) =>
				!saidDuring(end, entries).inside.some(
					(e) => e.capability === announces,
				),
		)
		.map((end) => end.caseId);
	const busy = spansOf(runs).filter(isBusy);
	const contradicted = entries.filter(
		(e) =>
			(e.capability === announces ||
				e.capability === "ready" ||
				e.capability === "conversational-waiting") &&
			busy.some(
				(s) =>
					s.sessionId === e.sessionId &&
					(e.atMs as number) >= s.startMs &&
					(e.atMs as number) < s.endMs,
			),
	).length;
	const announced = ends.length - missedCaseIds.length;
	return {
		row: [provider, variant, ends.length, announced, contradicted],
		missedCaseIds,
	};
}

function missRows(
	provider: AttentionProvider,
	runs: readonly Replayed[],
): (string | number)[][] {
	const entries = runs.flatMap((r) => r.entries.candidate);
	const name = (e: PredictedEntry) => `${e.capability} (${e.rule})`;
	const rows = spansOf(runs).flatMap((span) => {
		const capability = capabilityOf(span);
		if (!capability) return [];
		const of = reference(span, capability);
		const { held, inside } = saidDuring(of, entries);
		if (inside.some((e) => e.capability === capability)) return [];
		const said = [
			held ? `held ${name(held)}` : "held nothing",
			...inside.map(
				(e) =>
					`${name(e)} at +${Math.round((e.atMs as number) - span.startMs)} ms`,
			),
		].join("; ");
		return [[provider, of.caseId, capability, span.basis, said]];
	});
	return rows.sort((a, b) => String(a[1]).localeCompare(String(b[1])));
}

async function replayAll(
	sessions: readonly RecordedSession[],
): Promise<Replayed[]> {
	const runs: Replayed[] = [];
	for (const session of sessions) {
		const { spans, problems } = deriveLabels(session);
		runs.push({
			session,
			spans,
			problems: problems.length,
			entries: {
				candidate: await replaySession(session),
				"regex-shipped": regexEntries(session, "regex-shipped"),
				"regex-last-only": regexEntries(session, "regex-last-only"),
			},
		});
	}
	return runs;
}

function diagnosticRows(
	provider: AttentionProvider,
	tier: Tier,
	runs: readonly Replayed[],
): (string | number)[][] {
	return VARIANTS.flatMap((variant) =>
		VARIANT_CAPABILITIES[variant].map((capability) => {
			const s = score(runs, variant, capability);
			return [
				provider,
				tier,
				variant,
				capability,
				s.labelled,
				s.predicted,
				s.truePositives,
				s.falsePositives,
				s.misses,
				s.abstentions,
				s.unlabelled,
				s.unscoredPredictions,
				s.missedCaseIds.join(", "),
			];
		}),
	);
}

export function sourceRevision(
	cwd = dirname(fileURLToPath(import.meta.url)),
): string {
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
	// The regex baseline comes from `src` and `shared`.
	const changed = git(
		"status",
		"--porcelain",
		"--",
		":/scripts",
		":/services",
		":/src",
		":/shared",
	);
	return `${git("rev-parse", "HEAD")}${changed ? " with uncommitted changes" : ""}`;
}

function corpusCommit(corpus: string): string | null {
	const manifest = join(corpus, "manifest.json");
	if (!existsSync(manifest)) return null;
	return (
		(JSON.parse(readFileSync(manifest, "utf8")) as { sourceCommit?: string })
			.sourceCommit ?? null
	);
}

/** How often the recorder said its host had paused for over a second. */
function hostPauses(sessions: readonly RecordedSession[]): string {
	const count = (tier: Tier) =>
		sessions
			.filter((s) => s.tier === tier)
			.reduce(
				(n, s) => n + s.events.filter((e) => e.name === "host-lag").length,
				0,
			);
	return `Recorded host pauses over 1 s: ${count("real-model")} in real-model, ${count("scripted-model")} in scripted-model, ${count("no-login")} in no-login recordings.`;
}

const noCpuCount = (s: RecordedSession) =>
	s.events.some(
		(e) =>
			e.name === "machine-load" &&
			!(e.data as { cpus?: number } | undefined)?.cpus,
	);

export async function evaluateCorpus(o: {
	corpus: string;
	split: Split;
	provider?: AttentionProvider;
	recordingCpus?: number;
}): Promise<ReportInput> {
	const recordingCpus = o.recordingCpus ?? RECORDING_HOST_CPUS;
	const { sessions, skipped } = loadCorpus(o.corpus, {
		split: o.split,
		provider: o.provider,
		recordingCpus,
	});
	const providers = o.provider ? [o.provider] : PROVIDERS;

	const rows: Omit<ReportRow, "outcome">[] = [];
	const counts: Record<string, number> = {};
	const waits: Record<string, number> = {};
	const turnEndRows: (string | number)[][] = [];
	const misses: (string | number)[][] = [];
	const missedWaits: (string | number)[][] = [];
	const missedEnds: (string | number)[][] = [];
	const agreements: (string | number)[][] = [];
	const diagnostics: (string | number)[][] = [];
	const unproven: Record<Tier, number> = {
		"real-model": 0,
		"scripted-model": 0,
		"no-login": 0,
	};
	let lifecycle = 0;
	let problems = 0;
	let scoredTurnEnds = 0;

	for (const provider of providers) {
		const runs = await replayAll(
			sessions.filter((s) => s.provider === provider),
		);
		const real = runs.filter((r) => r.session.tier === "real-model");
		for (const tier of ["scripted-model", "no-login"] as const) {
			const of = runs.filter((r) => r.session.tier === tier);
			unproven[tier] += of.length;
			counts[`${provider} sessions ${tier}`] = of.length;
			if (of.length > 0) {
				diagnostics.push(...diagnosticRows(provider, tier, of));
			}
		}
		const failures = spansOf(real).filter(lifecycleFailure).length;
		counts[`${provider} sessions real-model`] = real.length;
		counts[`${provider} lifecycle-owned failures`] = failures;
		lifecycle += failures;
		problems += runs.reduce((n, r) => n + r.problems, 0);
		scoredTurnEnds += turnEnds(real).length;

		const cliVersions = [
			...new Set(real.map((r) => r.session.cliVersion)),
		].sort();
		for (const variant of VARIANTS) {
			for (const capability of VARIANT_CAPABILITIES[variant]) {
				rows.push({
					provider,
					capability,
					variant,
					labelSource: "recording",
					cliVersions,
					score: score(real, variant, capability),
				});
			}
			const s = combinedWaits(real, variant);
			const key = `${provider} ${variant}`;
			waits[`${key} labelled`] = s.labelled;
			waits[`${key} predicted`] = s.predicted;
			waits[`${key} matched`] = s.truePositives;
			waits[`${key} false positives`] = s.falsePositives;
			waits[`${key} missed`] = s.misses;
			if (s.missedCaseIds.length > 0) {
				const ids = s.missedCaseIds.join(", ");
				missedWaits.push([provider, "real-model", variant, ids]);
			}
			const end = turnEndRow(provider, real, variant);
			turnEndRows.push(end.row);
			if (end.missedCaseIds.length > 0) {
				missedEnds.push([provider, variant, end.missedCaseIds.join(", ")]);
			}
			const { agreeingMs, labelledMs } = timeAgreement(
				spansOf(real),
				real.flatMap((r) => r.entries[variant]),
			);
			agreements.push([
				provider,
				"real-model",
				variant,
				`${(labelledMs / 1_000).toFixed(1)} s`,
				percent(agreeingMs, labelledMs),
			]);
		}
		misses.push(...missRows(provider, real));
	}

	counts["skipped sessions"] = skipped.length;
	counts["label problems"] = problems;
	const uncounted = sessions.filter(noCpuCount).length;
	const settle = providers.map((p): [string, string] => {
		const t = readerFor(p).settle;
		return [
			`settle ms ${p} (working/waiting/completed/failed)`,
			`${t.working}/${t.waiting}/${t.idle}/${t.failed}`,
		];
	});

	const tables: ReportTable[] = [
		{
			title: "Turn ends (diagnostic)",
			note: "A `done` label cannot tell ready from conversational waiting. These say only whether the end of a turn was announced, and how often a finished or asking state was claimed while the label said the agent was busy.",
			columns: [
				"CLI",
				"Variant",
				"Labelled turn ends",
				"Announced",
				"Claimed while busy",
			],
			rows: turnEndRows,
		},
		{
			title: "Turn ends: not announced",
			note: "The labelled turn ends each detector said nothing about.",
			columns: ["CLI", "Variant", "Missed case IDs"],
			rows: missedEnds,
		},
		{
			title: "Combined waits: missed cases",
			note: "The waits each detector missed in the combined-wait diagnostic.",
			columns: ["CLI", "Tier", "Variant", "Missed case IDs"],
			rows: missedWaits,
		},
		{
			title: "Time-weighted agreement (secondary)",
			note: "The share of labelled time in which the latest reading agreed with the label; a turn-end reading agrees with `done`. It takes no part in any score or outcome.",
			columns: ["CLI", "Tier", "Variant", "Labelled time", "Agreement"],
			rows: agreements,
		},
		{
			title: "Candidate misses",
			note: "What the recorder said, and what the candidate said instead.",
			columns: ["CLI", "Case ID", "Capability", "Label basis", "Said"],
			rows: misses,
		},
		{
			title: "Scripted-model and no-login recordings",
			note: "No real model answered in these: they are not evidence of accuracy.",
			columns: [
				"CLI",
				"Tier",
				"Variant",
				"Capability",
				"Labelled",
				"Predicted",
				"TP",
				"FP",
				"Misses",
				"Abstentions",
				"Unlabelled",
				"Unscored",
				"Missed case IDs",
			],
			rows: diagnostics,
		},
		{
			title: "Skipped sessions",
			note: "Left out of every count above.",
			columns: ["Session", "Reason"],
			rows: [...skipped]
				.sort((a, b) => a.id.localeCompare(b.id))
				.map((s) => [s.id, s.reason]),
		},
	];

	return {
		meta: {
			sourceRevision: sourceRevision(),
			corpusCommit: corpusCommit(o.corpus),
			config: {
				split: o.split,
				cli: providers.join(","),
				recordingCpus,
				"sample interval ms": SAMPLE_INTERVAL_MS,
				"regex output batch ms": OUTPUT_BATCH_WINDOW_MS,
				...Object.fromEntries(settle),
				generatedAt: new Date().toISOString(),
			},
			counts,
		},
		rows,
		combinedWaits: waits,
		limitations: [
			...(o.split === "heldout"
				? [
						"The held-out recordings have been evaluated before: these figures are regression data, not fresh evidence.",
					]
				: []),
			`${unproven["scripted-model"]} scripted-model and ${unproven["no-login"]} no-login recordings are not evidence of accuracy and are not scored.`,
			`Uncertain labels: ${scoredTurnEnds} turn ends are labelled done, which cannot separate ready from conversational waiting. Both rows have no references, and a claim made inside a done span is unscored.`,
			"Right claims of ready and conversational waiting cannot be scored from recordings, so their precision covers only the claims made while the label said something else.",
			`${lifecycle} failures known only from a non-zero exit belong to the process lifecycle: counted, not scored.`,
			`${skipped.length} skipped sessions.`,
			"Missing frames: replay sees the recorded output bytes, not what a live terminal rendered or dropped.",
			`Timing gaps: onsets come from the recorder's hooks and keystrokes, not from the screen, and a busy host delays both. ${uncounted} recordings noted no CPU count and were judged against ${recordingCpus}. ${hostPauses(sessions)}`,
			"Waiting labels do not name a kind; every recorded wait is a permission request or a forced dialog, and is scored as explicit waiting.",
		],
		labellingTokens: 0,
		tables,
	};
}
