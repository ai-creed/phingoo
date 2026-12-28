// Turns scores into the report. It prints only IDs, counts and the names of
// rules and states, so a report can be shared without sharing a screen.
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
			outcome: i.proxyOnly
				? "insufficient evidence"
				: decide(r.score, {
						minimum: MINIMUM_EVIDENCE[r.provider]?.[r.capability],
						runtimeModelTokens: RUNTIME_MODEL_TOKENS,
					}),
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
	["Precision", (r) => percent(r.score.truePositives, r.score.predicted)],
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
