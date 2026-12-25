import type { SessionTier } from "./format.js";
import {
	SCORED_STATES,
	STATES,
	type Aggregate,
	type DelayStats,
	type Disagreement,
	type SessionScore,
	type TierReport,
} from "./score.js";

export type BenchResult = {
	generatedAt: string;
	split: string;
	detector: string;
	mode: string;
	filters: { cli: string | null; tier: string | null };
	sessions: {
		found: number;
		scored: number;
		/** Sessions left out, by reason. Never silently dropped. */
		skipped: Record<string, number>;
		/**
		 * Scored sessions that carry no `machine-load` event, so the host-load
		 * rule could not vet their timing. 0 when the rule is off.
		 */
		loadUnknown: number;
		/** The host-load rule's threshold (x CPU count), or null when off. */
		maxLoadPerCpu: number | null;
		labelProblems: number;
		/** CLIs replayed with the generic adapter (no dedicated one). */
		genericAdapterClis: string[];
		/** CLIs with hook events but no hook normalizer (hook modes). */
		missingHookNormalizerClis: string[];
	};
	targets: typeof TARGETS;
	/** One block per tier; tiers are never combined. */
	tiers: TierReport[];
	notes: string[];
	/** Per-session scores; omitted for the held-out split. */
	perSession?: Omit<SessionScore, "disagreements">[];
};

export const TARGETS = {
	tier: "real-model" as SessionTier,
	agreementStrict: 0.999,
	falseWaitingPer1000h: 1,
	missedWaitingShare: 0.005,
	delayP95Sec: 2,
};

const pct = (v: number | null, digits = 2) =>
	v === null ? "-" : `${(v * 100).toFixed(digits)}%`;
const num = (v: number | null, digits = 2) =>
	v === null ? "-" : v.toFixed(digits);
const sec = (v: number | null) => (v === null ? "-" : `${v.toFixed(2)}s`);

function table(rows: string[][]): string {
	const widths: number[] = [];
	for (const row of rows) {
		row.forEach((cell, i) => {
			widths[i] = Math.max(widths[i] ?? 0, cell.length);
		});
	}
	return rows
		.map((row) =>
			row
				.map((cell, i) =>
					i === 0 ? cell.padEnd(widths[i]) : cell.padStart(widths[i]),
				)
				.join("  ")
				.trimEnd(),
		)
		.join("\n");
}

function delayCell(d: DelayStats): string {
	if (d.transitions === 0) return "-";
	const p95 =
		d.unmatched > 0 && d.p95InclUnmatchedSec === null
			? "never"
			: sec(d.p95InclUnmatchedSec);
	return `${sec(d.medianSec)} / ${sec(d.p95Sec)} / ${p95}`;
}

function row(name: string, a: Aggregate): string[] {
	return [
		name,
		String(a.sessions),
		a.agentHours.toFixed(3),
		pct(a.agreementStrict),
		pct(a.agreementGrace),
		String(a.falseWaiting),
		num(a.falseWaitingPer1000h, 1),
		`${a.missedWaiting}/${a.waitingIntervals}`,
		pct(a.missedWaitingShare, 1),
		delayCell(a.delay.all),
		`${a.delay.all.unmatched}/${a.delay.all.transitions}`,
	];
}

const TIER_NOTE: Record<string, string> = {
	"real-model":
		"real CLI + real model: the only tier that counts toward the targets",
	"scripted-model":
		"real CLI + scripted model: adapter regression only, not proof of accuracy",
	"no-login": "onboarding / sign-in screens only",
};

export function formatReport(result: BenchResult): string {
	const out: string[] = [];
	out.push(
		`attention bench  split=${result.split}  detector=${result.detector}  mode=${result.mode}` +
			(result.filters.cli ? `  cli=${result.filters.cli}` : "") +
			(result.filters.tier ? `  tier=${result.filters.tier}` : ""),
	);
	const skipped = Object.entries(result.sessions.skipped)
		.map(([k, v]) => `${v} ${k}`)
		.join(", ");
	out.push(
		`sessions: ${result.sessions.found} found, ${result.sessions.scored} scored` +
			(skipped ? `, skipped: ${skipped}` : "") +
			(result.sessions.loadUnknown
				? `, ${result.sessions.loadUnknown} scored with host load unknown`
				: "") +
			(result.sessions.labelProblems
				? `, ${result.sessions.labelProblems} malformed label events`
				: ""),
	);
	if (result.sessions.genericAdapterClis.length > 0) {
		out.push(
			`no dedicated adapter (generic fallback used): ${result.sessions.genericAdapterClis.join(", ")}`,
		);
	}
	if (result.sessions.missingHookNormalizerClis.length > 0) {
		out.push(
			`no hook normalizer (no hook signals fed): ${result.sessions.missingHookNormalizerClis.join(", ")}`,
		);
	}
	if (result.tiers.length === 0) out.push("\nNo scored sessions.");
	for (const tier of result.tiers) {
		out.push("");
		out.push(`== tier: ${tier.tier} (${TIER_NOTE[tier.tier] ?? ""}) ==`);
		const rows: string[][] = [
			[
				"group",
				"sessions",
				"agent-h",
				"agree",
				"agree+2s",
				"false-wait",
				"/1000h",
				"missed-wait",
				"missed%",
				"delay p50 / p95 / p95-incl-unmatched",
				"unmatched",
			],
			row("ALL", tier.overall),
		];
		for (const [cli, a] of Object.entries(tier.byCli))
			rows.push(row(`cli:${cli}`, a));
		for (const [origin, a] of Object.entries(tier.byOrigin)) {
			rows.push(row(`origin:${origin}`, a));
		}
		out.push(table(rows));

		const delayRows: string[][] = [
			[
				"delay to",
				"transitions",
				"unmatched",
				"p50",
				"p95",
				"p95 incl. unmatched",
			],
		];
		for (const s of SCORED_STATES) {
			const d = tier.overall.delay[s];
			if (d.transitions === 0) continue;
			delayRows.push([
				s,
				String(d.transitions),
				String(d.unmatched),
				sec(d.medianSec),
				sec(d.p95Sec),
				d.unmatched > 0 && d.p95InclUnmatchedSec === null
					? "never"
					: sec(d.p95InclUnmatchedSec),
			]);
		}
		if (delayRows.length > 1) out.push("", table(delayRows));

		const conf: string[][] = [["true \\ detected (s)", ...STATES]];
		for (const t of SCORED_STATES) {
			const cells = STATES.map((d) => tier.overall.confusion[t][d]);
			if (cells.every((c) => c === 0)) continue;
			conf.push([t, ...cells.map((c) => c.toFixed(1))]);
		}
		if (conf.length > 1) out.push("", table(conf));
		if ((tier.overall.screenLabelledShare ?? 0) > 0) {
			out.push(
				`note: ${pct(tier.overall.screenLabelledShare, 1)} of labelled time has screen-derived labels (weaker evidence)`,
			);
		}
		if (tier.overall.unscoredWaitingEntries > 0) {
			out.push(
				`note: ${tier.overall.unscoredWaitingEntries} detector entries into waiting fell in unlabelled time (not scored)`,
			);
		}
		if (tier.tier === TARGETS.tier) {
			const a = tier.overall;
			const verdict = (ok: boolean | null) =>
				ok === null ? "n/a" : ok ? "MET" : "NOT MET";
			out.push(
				"",
				`targets (${tier.tier}): agreement>=99.9% ${verdict(a.agreementStrict === null ? null : a.agreementStrict >= TARGETS.agreementStrict)}` +
					` | false-wait<=1/1000h ${verdict(a.falseWaitingPer1000h === null ? null : a.falseWaitingPer1000h <= TARGETS.falseWaitingPer1000h)}` +
					` | missed<=0.5% ${verdict(a.missedWaitingShare === null ? null : a.missedWaitingShare <= TARGETS.missedWaitingShare)}` +
					` | p95 delay<2s ${verdict(a.delay.all.transitions === 0 ? null : a.delay.all.p95InclUnmatchedSec !== null && a.delay.all.p95InclUnmatchedSec < TARGETS.delayP95Sec)}`,
				`  (with ${a.agentHours.toFixed(3)} agent-hours, a rate of <=1 per 1,000 h cannot be demonstrated below ~3,000 h even with zero false alarms)`,
			);
		}
	}
	if (result.notes.length > 0) {
		out.push("");
		for (const n of result.notes) out.push(`note: ${n}`);
	}
	return out.join("\n");
}

export type Miss = Disagreement & {
	sessionId: string;
	cli: string;
	tier: SessionTier;
	dir: string;
	screen?: string[];
	/** Time of the screen capture (middle of the span). */
	screenAt?: number;
};

export function formatMisses(misses: readonly Miss[]): string {
	const out: string[] = [];
	misses.forEach((m, i) => {
		out.push(
			`#${i + 1}  ${m.cli}/${m.sessionId}  [${m.tier}]  ${m.t0.toFixed(2)}s-${m.t1.toFixed(2)}s (${(m.t1 - m.t0).toFixed(2)}s)`,
			`    true=${m.truth} (${m.basis})  detected=${m.detected}  rule=${m.rule}`,
		);
		if (m.screen) {
			const lines = [...m.screen];
			while (lines.length > 0 && lines[lines.length - 1].trim() === "")
				lines.pop();
			out.push(
				`    screen at ${m.screenAt?.toFixed(2)}s (bottom ${Math.min(16, lines.length)} lines):`,
			);
			for (const l of lines.slice(-16)) out.push(`    | ${l}`);
		}
		out.push("");
	});
	return out.join("\n");
}
