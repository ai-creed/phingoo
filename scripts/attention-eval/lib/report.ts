// Turns scores into the report. It prints only IDs, counts and the names of
// rules and states, so a report can be shared without sharing a screen.
import { type Dirent, existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { z } from "zod";

import type { AttentionProvider } from "../../../services/attention/types.js";
import { decide, MINIMUM_EVIDENCE, type Outcome } from "./decide.js";
import {
	type Capability,
	type CapabilityScore,
	type LabelSource,
	scoreCapability,
} from "./score.js";

export type ReportRow = {
	provider: AttentionProvider;
	capability: Capability;
	variant: "candidate" | "regex-shipped" | "regex-last-only" | "self-report";
	labelSource: LabelSource;
	cliVersions: string[];
	score: CapabilityScore;
	outcome: Outcome;
};

/** A table of counts that takes no part in any decision. */
export type ReportTable = {
	title: string;
	note: string;
	columns: string[];
	rows: (string | number)[][];
};

export type ReportInput = {
	meta: {
		sourceRevision: string;
		corpusCommit: string | null;
		config: Record<string, string | number>;
		counts: Record<string, number>;
	};
	rows: Omit<ReportRow, "outcome">[];
	combinedWaits: Record<string, number>;
	limitations: string[];
	labellingTokens: number;
	tables?: ReportTable[];
	/** The label sources to print rows for, when recordings are not one. */
	sources?: LabelSource[];
	/** Untimed proxy labels: nothing is judged against the thresholds. */
	proxyOnly?: boolean;
	/** The CLIs that reported, when the rows alone cannot say. */
	selfReported?: AttentionProvider[];
};

export const PROVIDERS: readonly AttentionProvider[] = ["claude", "codex"];
export const CAPABILITIES: readonly Capability[] = [
	"working",
	"explicit-waiting",
	"conversational-waiting",
	"ready",
	"failed",
];
const VARIANTS: readonly ReportRow["variant"][] = [
	"candidate",
	"regex-shipped",
	"regex-last-only",
	"self-report",
];
const SOURCES: readonly LabelSource[] = ["recording", "self-report", "model"];

/** The runtime detector is rules over the screen: it calls no model. */
const RUNTIME_MODEL_TOKENS = 0;

const emptyScore = () =>
	scoreCapability({
		capability: "working",
		references: [],
		entries: [],
		labelled: [],
		uncertain: 0,
		unlabelled: 0,
	});

function askedProviders(i: ReportInput): readonly AttentionProvider[] {
	const asked = PROVIDERS.filter(
		(p) => i.meta.config.cli === undefined || i.meta.config.cli === p,
	);
	return asked.length > 0 ? asked : PROVIDERS;
}

const judge = (r: Omit<ReportRow, "outcome">): Outcome =>
	decide(r.score, {
		minimum: MINIMUM_EVIDENCE[r.provider]?.[r.capability],
		runtimeModelTokens: RUNTIME_MODEL_TOKENS,
	});

/** Every CLI and capability gets a candidate row, measured or not. */
function allRows(i: ReportInput): ReportRow[] {
	const providers = askedProviders(i);
	const sources = new Set<LabelSource>([
		...(i.sources ?? (["recording"] as const)),
		...i.rows.map((r) => r.labelSource),
	]);
	const rows = [...i.rows];
	for (const labelSource of sources) {
		for (const provider of providers) {
			for (const capability of CAPABILITIES) {
				const measured = rows.some(
					(r) =>
						r.variant === "candidate" &&
						r.labelSource === labelSource &&
						r.provider === provider &&
						r.capability === capability,
				);
				if (measured) continue;
				rows.push({
					provider,
					capability,
					variant: "candidate",
					labelSource,
					cliVersions: [],
					score: emptyScore(),
				});
			}
		}
	}
	const order = (r: Omit<ReportRow, "outcome">) => [
		SOURCES.indexOf(r.labelSource),
		PROVIDERS.indexOf(r.provider),
		VARIANTS.indexOf(r.variant),
		CAPABILITIES.indexOf(r.capability),
	];
	return rows
		.sort((a, b) => {
			const [x, y] = [order(a), order(b)];
			const at = x.findIndex((value, k) => value !== y[k]);
			return at < 0 ? 0 : x[at] - y[at];
		})
		.map((r) => ({
			...r,
			outcome: i.proxyOnly ? "insufficient evidence" : judge(r),
		}));
}

/** Rounded down: 99.999% must not read as 100%. */
export function percent(hits: number, of: number): string {
	if (of === 0) return "n/a";
	return `${Math.floor((hits * 10_000) / of) / 100}%`;
}

const COLUMNS: [string, (r: ReportRow) => string | number][] = [
	["CLI", (r) => r.provider],
	["Capability", (r) => r.capability],
	["Variant", (r) => r.variant],
	["Versions", (r) => r.cliVersions.join(", ") || "none"],
	["Label source", (r) => r.labelSource],
	["Labelled", (r) => r.score.labelled],
	["Predicted", (r) => r.score.predicted],
	["TP", (r) => r.score.truePositives],
	["FP", (r) => r.score.falsePositives],
	["Misses", (r) => r.score.misses],
	["Abstentions", (r) => r.score.abstentions],
	["Uncertain", (r) => r.score.uncertain],
	["Unlabelled", (r) => r.score.unlabelled],
	["Unscored", (r) => r.score.unscoredPredictions],
	["Coverage", (r) => `${(r.score.coverageMs / 1_000).toFixed(1)} s`],
	[
		"Precision",
		(r) =>
			// Null also where right claims count but wrong ones cannot be told.
			r.score.precision === null
				? "n/a"
				: percent(r.score.truePositives, r.score.predicted),
	],
	["Recall", (r) => percent(r.score.truePositives, r.score.labelled)],
	[
		"p95 delay",
		(r) =>
			r.score.p95DelayMs === null
				? "n/a"
				: `${Math.ceil(r.score.p95DelayMs)} ms`,
	],
	[
		"Timed matches",
		(r) => `${r.score.timedMatches} of ${r.score.truePositives}`,
	],
	["Outcome", (r) => r.outcome],
];

function markdownTable(
	columns: string[],
	rows: (string | number)[][],
): string[] {
	const line = (cells: (string | number)[]) => `| ${cells.join(" | ")} |`;
	return [line(columns), line(columns.map(() => "---")), ...rows.map(line)];
}

function toMarkdown(i: ReportInput, scores: ReportRow[]): string {
	const versions = PROVIDERS.flatMap((provider) => {
		const seen = new Set(
			scores
				.filter((r) => r.provider === provider)
				.flatMap((r) => r.cliVersions),
		);
		return seen.size > 0 ? [`${provider} ${[...seen].sort().join(", ")}`] : [];
	});
	const list = (record: Record<string, string | number>) =>
		Object.entries(record).map(([key, value]) => `- ${key}: ${value}`);
	const out = [
		"# Attention detection evaluation",
		"",
		"## Run",
		"",
		`- Source revision: ${i.meta.sourceRevision}`,
		`- Corpus commit: ${i.meta.corpusCommit ?? "not recorded"}`,
		`- CLI versions: ${versions.join("; ") || "none"}`,
		...list(i.meta.config),
		"",
		"## Counts",
		"",
		...list(i.meta.counts),
	];

	for (const source of SOURCES) {
		const rows = scores.filter((r) => r.labelSource === source);
		if (rows.length === 0) continue;
		const proxy = source === "recording" ? "" : " (proxy, not human-verified)";
		out.push(
			"",
			`## Label source: ${source}${proxy}`,
			"",
			...markdownTable(
				COLUMNS.map(([name]) => name),
				rows.map((r) => COLUMNS.map(([, cell]) => cell(r))),
			),
		);
	}
	for (const provider of askedProviders(i)) {
		const recorded =
			i.selfReported?.includes(provider) ??
			i.rows.some(
				(r) =>
					r.provider === provider &&
					(r.variant === "self-report" || r.labelSource === "self-report"),
			);
		if (!recorded) {
			out.push("", `Baseline ${provider} self-report: not recorded`);
		}
	}

	out.push("", "## Missed case IDs", "");
	for (const r of scores) {
		if (r.score.missedCaseIds.length === 0) continue;
		out.push(
			`- ${r.provider} ${r.capability}, ${r.variant} (${r.labelSource}): ${r.score.missedCaseIds.join(", ")}`,
		);
	}

	out.push(
		"",
		"## Combined waits (diagnostic)",
		"",
		"Both kinds of wait together, for detectors that do not say which.",
		"",
		...list(i.combinedWaits),
	);
	for (const t of i.tables ?? []) {
		out.push(
			"",
			`## ${t.title}`,
			"",
			t.note,
			"",
			...markdownTable(t.columns, t.rows),
		);
	}
	out.push(
		"",
		"## Model tokens",
		"",
		`- Labelling: ${i.labellingTokens}`,
		`- Runtime detector: ${RUNTIME_MODEL_TOKENS}`,
		"- Remaining MCP calls: not measured",
		"",
		"## Limitations",
		"",
		...i.limitations.map((limitation) => `- ${limitation}`),
		"",
	);
	return out.join("\n");
}

export function buildReport(i: ReportInput): {
	scores: ReportRow[];
	markdown: string;
} {
	const scores = allRows(i);
	return { scores, markdown: toMarkdown(i, scores) };
}

/** Writes `report.json`, which `mergeReports` reads, and `report.md`. */
export async function writeReport(
	out: string,
	input: ReportInput,
): Promise<{ scores: ReportRow[]; markdown: string }> {
	const { scores, markdown } = buildReport(input);
	const { rows: _unjudged, ...rest } = input;
	await mkdir(out, { recursive: true });
	await writeFile(
		join(out, "report.json"),
		`${JSON.stringify({ ...rest, scores }, null, "\t")}\n`,
	);
	await writeFile(join(out, "report.md"), markdown);
	return { scores, markdown };
}

const count = z.number().nonnegative();
/** What the merged report reads of a `report.json`. */
const STORED = z.object({
	meta: z.object({
		sourceRevision: z.string(),
		corpusCommit: z.string().nullable(),
	}),
	scores: z.array(
		z.object({
			provider: z.enum(["claude", "codex"]),
			capability: z.enum([
				...["working", "explicit-waiting", "conversational-waiting"],
				...["ready", "failed"],
			] as const),
			variant: z.enum([
				...["candidate", "regex-shipped", "regex-last-only"],
				"self-report",
			] as const),
			labelSource: z.enum(["recording", "self-report", "model"]),
			cliVersions: z.array(z.string()),
			outcome: z.enum([
				...["eligible", "below threshold", "insufficient evidence"],
			] as const),
			score: z
				.object({
					labelled: count,
					predicted: count,
					truePositives: count,
					falsePositives: count,
					misses: count,
					abstentions: count,
					uncertain: count,
					unlabelled: count,
					unscoredPredictions: count,
					coverageMs: count,
					precision: count.nullable(),
					recall: count.nullable(),
					p95DelayMs: count.nullable(),
					timedMatches: count,
					untimedMatches: count,
					missedCaseIds: z.array(z.string()),
				})
				// An outcome judged from counts that contradict each other means nothing.
				.refine(
					(s) =>
						s.truePositives + s.misses === s.labelled &&
						s.truePositives + s.falsePositives === s.predicted &&
						s.timedMatches + s.untimedMatches === s.truePositives &&
						s.missedCaseIds.length === s.misses,
				),
		}),
	),
	limitations: z.array(z.string()),
	tables: z
		.array(
			z.object({
				title: z.string(),
				columns: z.array(z.string()),
				rows: z.array(z.array(z.union([z.string(), z.number()]))),
			}),
		)
		.optional(),
});

type Stored = z.infer<typeof STORED> & { folder: string };

/**
 * A stored `eligible` may come from another minimum or another hand, so the row
 * is judged again. Only recordings are evidence enough, and a merge never
 * raises an outcome.
 */
function rejudged(r: ReportRow): ReportRow {
	if (r.outcome !== "eligible") return r;
	const isEvidence = r.labelSource === "recording";
	return { ...r, outcome: isEvidence ? judge(r) : "insufficient evidence" };
}

/** The tables that name what a run missed or left out. */
const CARRIED_OVER = [
	"Combined waits: missed cases",
	"Turn ends: not announced",
	"Skipped sessions",
	"Left out",
];

/** Every folder below `dir`; a link is not followed. */
function foldersIn(dir: string, closed: (dir: string) => void): string[] {
	let entries: Dirent[];
	try {
		entries = readdirSync(dir, { withFileTypes: true });
	} catch {
		closed(dir);
		return [];
	}
	const inside = entries
		.filter((entry) => entry.isDirectory())
		.flatMap((entry) => foldersIn(join(dir, entry.name), closed));
	return [dir, ...inside];
}

function folderSection(r: Stored): string[] {
	const missed = r.scores.filter((s) => s.score.missedCaseIds.length > 0);
	return [
		"",
		`## Folder: ${r.folder}`,
		"",
		`- Source revision: ${r.meta.sourceRevision}`,
		`- Corpus commit: ${r.meta.corpusCommit ?? "not recorded"}`,
		"",
		"### Limitations",
		"",
		...r.limitations.map((limitation) => `- ${limitation}`),
		...(r.tables ?? [])
			.filter((t) => CARRIED_OVER.includes(t.title))
			.flatMap((t) => [
				"",
				`### ${t.title}`,
				"",
				...markdownTable(t.columns, t.rows),
			]),
		...(missed.length === 0
			? []
			: [
					"",
					"### Missed case IDs",
					"",
					...missed.map(
						(s) =>
							`- ${s.provider} ${s.capability}, ${s.variant} (${s.labelSource}): ${s.score.missedCaseIds.join(", ")}`,
					),
				]),
	];
}

/**
 * Sets the rows of every `report.json` below `in` side by side. Nothing is
 * added up: the folders may share examples and do not share label sources.
 */
export function mergeReports(o: { in: string; out: string }): {
	markdown: string;
	skipped: { folder: string; reason: string }[];
} {
	const nothing = () => new Error(`no report.json of this tool below ${o.in}`);
	if (!existsSync(o.in)) throw nothing();
	// The merged report writes none, so this one is another command's.
	if (existsSync(join(o.out, "report.json"))) {
		throw new Error(
			`${o.out} already holds a report.json; give --out another folder`,
		);
	}
	const reports: Stored[] = [];
	const skipped: { folder: string; reason: string }[] = [];
	const named = (dir: string) => relative(o.in, dir) || ".";
	const folders = foldersIn(o.in, (dir) =>
		skipped.push({ folder: named(dir), reason: "cannot be listed" }),
	);
	for (const dir of folders) {
		const file = join(dir, "report.json");
		if (!existsSync(file)) continue;
		const folder = named(dir);
		let json: unknown;
		try {
			json = JSON.parse(readFileSync(file, "utf8"));
		} catch {
			skipped.push({ folder, reason: "damaged" });
			continue;
		}
		const stored = STORED.safeParse(json);
		if (stored.success) reports.push({ ...stored.data, folder });
		else skipped.push({ folder, reason: "not a report of this tool" });
	}
	if (reports.length === 0) throw nothing();
	reports.sort((a, b) => a.folder.localeCompare(b.folder));
	skipped.sort((a, b) => a.folder.localeCompare(b.folder));

	const order = (r: ReportRow) => [
		PROVIDERS.indexOf(r.provider),
		CAPABILITIES.indexOf(r.capability),
		SOURCES.indexOf(r.labelSource),
	];
	// The folders are sorted already, and the sort keeps their order.
	const rows = reports
		.flatMap((r) => r.scores.map((row) => ({ row, folder: r.folder })))
		.sort((a, b) => {
			const [x, y] = [order(a.row), order(b.row)];
			const at = x.findIndex((value, k) => value !== y[k]);
			return at < 0 ? 0 : x[at] - y[at];
		});
	const markdown = [
		"# Attention detection evaluation: all reports",
		"",
		"No capability is promoted. These rows only compare: nothing in the app reads them.",
		"Each row is one report's own. Nothing is added up across folders.",
		"",
		...markdownTable(
			[...COLUMNS.map(([name]) => name), "Folder"],
			rows.map((r) => [
				...COLUMNS.map(([, cell]) => cell(rejudged(r.row))),
				r.folder.replaceAll("|", "\\|"),
			]),
		),
		...reports.flatMap(folderSection),
		...(skipped.length === 0
			? []
			: [
					"",
					"## Skipped reports",
					"",
					...skipped.map((s) => `- ${s.folder}: ${s.reason}`),
				]),
		"",
	].join("\n");
	return { markdown, skipped };
}
