// Attention benchmark CLI. See scripts/attention-bench/README.md.
//
//   npx tsx --tsconfig scripts/tsconfig.tsx.json scripts/attention-bench/bench.ts \
//     --split corpus [--cli claude] [--tier real-model] [--mode screen] \
//     [--detector new|legacy-last|legacy-shipped] [--json out.json] [--save] [--misses 10] \
//     [--terminal-state on|off] [--max-load 2|off]
import os from "node:os";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	statSync,
	writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { adapterById } from "../../services/attention/detector/adapters/index.js";
import type { AgentAdapter } from "../../services/attention/detector/types.js";
import { CORPUS_ROOT, type SessionEvent } from "./lib/format.js";
import { deriveLabels } from "./lib/label.js";
import { legacyTimeline, type LegacyVariant } from "./lib/legacy.js";
import {
	REPLAY_MODES,
	loadSession,
	replaySession,
	type LoadedSession,
	type ReplayMode,
	type TimelineSpan,
} from "./lib/replay.js";
import {
	TARGETS,
	formatMisses,
	formatReport,
	type BenchResult,
	type Miss,
} from "./lib/report.js";
import {
	aggregateByTier,
	scoreSession,
	type SessionScore,
} from "./lib/score.js";

export type Split = "corpus" | "heldout" | "all";
export type DetectorName = "new" | LegacyVariant;

export type BenchOptions = {
	repoRoot: string;
	split: Split;
	cli: string | null;
	tier: string | null;
	mode: ReplayMode;
	detector: DetectorName;
	misses: number;
	/**
	 * Feed the agents' own OSC 7501 state reports found in the pty stream
	 * (screen modes of the new detector). Default true; false shows the
	 * rendered screen alone.
	 */
	terminalState?: boolean;
	/**
	 * Host-load rule: skip a session whose recorder measured a 1-minute load
	 * average above this many times the CPU count, at its start or its end.
	 * Default 2; null keeps every session. See `hostLoad`.
	 */
	maxLoadPerCpu?: number | null;
	/** Adapter for a CLI instead of the registry's (tests of the mechanics). */
	adapterFor?: (cli: string) => AgentAdapter | null;
};

export const DEFAULT_MAX_LOAD_PER_CPU = 2;

export type HostLoad = { atStart: number; atEnd: number; cpus: number };

/**
 * The host load the recorder measured around one session: its `machine-load`
 * driver event, `{ atStart, atEnd[, cpus] }` (1-minute load averages; `cpus`
 * is recorded since the rule exists, older recordings fall back to
 * `fallbackCpus`, the CPU count of the machine running the bench — recordings
 * and bench have so far shared one host). Null when the session carries no
 * such event.
 *
 * Why it matters: on an overloaded host TUIs take seconds to paint and hooks
 * arrive late, so both the labels' timestamps and the recorded screen lag the
 * agent by amounts that have nothing to do with the detector. The rule built
 * on this reads the recorder's host clock measurements ONLY — never the
 * screen, the labels or a detector result — so it cannot be used to drop
 * sessions the detector gets wrong.
 */
export function hostLoad(
	events: readonly SessionEvent[],
	fallbackCpus: number,
): HostLoad | null {
	for (let i = events.length - 1; i >= 0; i--) {
		const e = events[i];
		if (e.kind !== "driver" || e.name !== "machine-load") continue;
		const d = e.data as
			| { atStart?: unknown; atEnd?: unknown; cpus?: unknown }
			| undefined;
		if (typeof d?.atStart !== "number" || typeof d.atEnd !== "number") {
			return null;
		}
		const cpus =
			typeof d.cpus === "number" && d.cpus > 0 ? d.cpus : fallbackCpus;
		return { atStart: d.atStart, atEnd: d.atEnd, cpus };
	}
	return null;
}

const DETECTORS: readonly DetectorName[] = [
	"new",
	"legacy-last",
	"legacy-shipped",
];

function subdirs(dir: string): string[] {
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((n) => !n.startsWith("."))
		.map((n) => path.join(dir, n))
		.filter((p) => statSync(p).isDirectory())
		.sort();
}

/** `<root>/<split>/<cli>/<version>/<id>/` directories. */
export function findSessionDirs(
	repoRoot: string,
	split: Split,
	cli: string | null,
): string[] {
	const splits = split === "all" ? ["corpus", "heldout"] : [split];
	const out: string[] = [];
	for (const s of splits) {
		for (const cliDir of subdirs(path.join(repoRoot, CORPUS_ROOT, s))) {
			if (cli && path.basename(cliDir) !== cli) continue;
			for (const versionDir of subdirs(cliDir))
				out.push(...subdirs(versionDir));
		}
	}
	return out;
}

export async function runBench(
	options: BenchOptions,
): Promise<{ result: BenchResult; misses: Miss[] }> {
	if (options.misses > 0 && options.split !== "corpus") {
		throw new Error(
			"--misses is only available for --split corpus: the held-out split returns scores only",
		);
	}
	const dirs = findSessionDirs(options.repoRoot, options.split, options.cli);
	const skipped: Record<string, number> = {};
	const skip = (reason: string) => {
		skipped[reason] = (skipped[reason] ?? 0) + 1;
	};
	const scores: SessionScore[] = [];
	const loaded = new Map<string, LoadedSession>();
	const genericClis = new Set<string>();
	const noNormalizerClis = new Set<string>();
	let labelProblems = 0;
	let loadUnknown = 0;
	const maxLoadPerCpu =
		options.maxLoadPerCpu === undefined
			? DEFAULT_MAX_LOAD_PER_CPU
			: options.maxLoadPerCpu;
	const adapterFor = options.adapterFor ?? adapterById;

	for (const dir of dirs) {
		if (
			!existsSync(path.join(dir, "meta.json")) ||
			!existsSync(path.join(dir, "session.cast"))
		) {
			skip("incomplete (no meta.json or session.cast)");
			continue;
		}
		let session: LoadedSession;
		try {
			session = loadSession(dir);
		} catch {
			skip("unreadable");
			continue;
		}
		if (options.tier && session.meta.tier !== options.tier) continue;
		if (existsSync(path.join(dir, "DRIVER_ERROR.txt"))) {
			// The driver lost control, so its labels cannot be trusted.
			skip("driver error (labels untrusted)");
			continue;
		}
		if (maxLoadPerCpu !== null) {
			const load = hostLoad(session.events, os.cpus().length);
			if (
				load &&
				Math.max(load.atStart, load.atEnd) > maxLoadPerCpu * load.cpus
			) {
				skip(`host load > ${maxLoadPerCpu}x CPUs (timing untrusted)`);
				continue;
			}
		}
		const labels = deriveLabels(session.events, session.meta, session.endSec);
		labelProblems += labels.problems.length;
		if (!labels.spans.some((s) => s.state !== "unknown")) {
			skip("no labels");
			continue;
		}
		let timeline: TimelineSpan[];
		if (options.detector === "new") {
			const replay = await replaySession(session, {
				mode: options.mode,
				terminalState: options.terminalState,
				adapter: adapterFor(session.meta.cli) ?? undefined,
			});
			timeline = replay.timeline;
			if (options.mode !== "hooks" && !adapterFor(session.meta.cli)) {
				genericClis.add(session.meta.cli);
			}
			if (
				options.mode !== "screen" &&
				!replay.hookNormalizer &&
				session.events.some((e) => e.kind === "hook")
			) {
				noNormalizerClis.add(session.meta.cli);
			}
		} else {
			timeline = legacyTimeline(session, options.detector);
		}
		const score = scoreSession(session.meta, labels.spans, timeline);
		scores.push(score);
		if (maxLoadPerCpu !== null && !hostLoad(session.events, os.cpus().length)) {
			loadUnknown++;
		}
		if (options.misses > 0) loaded.set(session.meta.id, session);
	}

	const notes: string[] = [];
	if (options.detector !== "new") {
		notes.push(
			"legacy baseline = classifyOutput over raw pty chunks. The legacy 'with self-report' path (agent calls the MCP status tool) cannot be scored on these recordings: the recorded agents did not run that tool.",
		);
	}
	if (
		options.detector === "new" &&
		options.mode !== "hooks" &&
		options.terminalState === false
	) {
		notes.push(
			"--terminal-state off: the agents' own OSC 7501 state reports in the pty stream were NOT fed; this is the rendered screen alone, not what the app sees.",
		);
	}
	if (options.detector === "new" && options.mode !== "screen") {
		notes.push(
			"hook modes: labels are partly derived from the same hook events the detector is fed, so agreement here is not independent evidence.",
		);
	}
	const result: BenchResult = {
		generatedAt: new Date().toISOString(),
		split: options.split,
		detector: options.detector,
		mode: options.detector === "new" ? options.mode : "raw-output",
		filters: { cli: options.cli, tier: options.tier },
		sessions: {
			found: dirs.length,
			scored: scores.length,
			skipped,
			loadUnknown,
			maxLoadPerCpu,
			labelProblems,
			genericAdapterClis: [...genericClis].sort(),
			missingHookNormalizerClis: [...noNormalizerClis].sort(),
		},
		targets: TARGETS,
		tiers: aggregateByTier(scores),
		notes,
	};
	if (options.split === "corpus") {
		result.perSession = scores.map(({ disagreements: _d, ...rest }) => rest);
	}

	const misses: Miss[] = [];
	if (options.misses > 0) {
		const all: Miss[] = [];
		for (const s of scores) {
			const session = loaded.get(s.id);
			if (!session) continue;
			for (const d of s.disagreements) {
				all.push({
					...d,
					sessionId: s.id,
					cli: s.cli,
					tier: s.tier,
					dir: session.dir,
				});
			}
		}
		all.sort((a, b) => b.t1 - b.t0 - (a.t1 - a.t0));
		misses.push(...all.slice(0, options.misses));
		const bySession = new Map<string, Miss[]>();
		for (const m of misses) {
			bySession.set(m.sessionId, [...(bySession.get(m.sessionId) ?? []), m]);
		}
		for (const [id, list] of bySession) {
			const session = loaded.get(id);
			if (!session) continue;
			const times = list.map((m) => (m.t0 + m.t1) / 2);
			const replay = await replaySession(session, {
				mode: "screen",
				snapshotsAt: times,
				adapter: adapterFor(session.meta.cli) ?? undefined,
			});
			list.forEach((m, i) => {
				m.screenAt = times[i];
				m.screen = replay.snapshots.get(times[i]);
			});
		}
	}
	return { result, misses };
}

function parseArgs(argv: string[]): BenchOptions & {
	json: string | null;
	save: boolean;
} {
	const get = (name: string): string | null => {
		const i = argv.indexOf(`--${name}`);
		if (i < 0) return null;
		const v = argv[i + 1];
		if (v === undefined || v.startsWith("--")) {
			throw new Error(`--${name} needs a value`);
		}
		return v;
	};
	const known = new Set([
		"--split",
		"--cli",
		"--tier",
		"--mode",
		"--detector",
		"--json",
		"--misses",
		"--save",
		"--root",
		"--terminal-state",
		"--max-load",
	]);
	for (const a of argv) {
		if (a.startsWith("--") && !known.has(a))
			throw new Error(`unknown option ${a}`);
	}
	const split = (get("split") ?? "corpus") as Split;
	if (!["corpus", "heldout", "all"].includes(split)) {
		throw new Error("--split must be corpus, heldout or all");
	}
	const mode = (get("mode") ?? "screen") as ReplayMode;
	if (!REPLAY_MODES.includes(mode)) {
		throw new Error(`--mode must be one of ${REPLAY_MODES.join(", ")}`);
	}
	const detector = (get("detector") ?? "new") as DetectorName;
	if (!DETECTORS.includes(detector)) {
		throw new Error(`--detector must be one of ${DETECTORS.join(", ")}`);
	}
	const missesRaw = get("misses");
	const misses = missesRaw === null ? 0 : Number(missesRaw);
	if (!Number.isInteger(misses) || misses < 0) {
		throw new Error("--misses needs a whole number");
	}
	const terminalStateRaw = get("terminal-state") ?? "on";
	if (terminalStateRaw !== "on" && terminalStateRaw !== "off") {
		throw new Error("--terminal-state must be on or off");
	}
	const maxLoadRaw = get("max-load");
	const maxLoadPerCpu =
		maxLoadRaw === null
			? DEFAULT_MAX_LOAD_PER_CPU
			: maxLoadRaw === "off"
				? null
				: Number(maxLoadRaw);
	if (
		maxLoadPerCpu !== null &&
		!(Number.isFinite(maxLoadPerCpu) && maxLoadPerCpu > 0)
	) {
		throw new Error("--max-load needs a positive number (x CPU count) or off");
	}
	return {
		terminalState: terminalStateRaw === "on",
		maxLoadPerCpu,
		repoRoot:
			get("root") ??
			path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.."),
		split,
		cli: get("cli"),
		tier: get("tier"),
		mode,
		detector,
		misses,
		json: get("json"),
		save: argv.includes("--save"),
	};
}

async function main(): Promise<void> {
	const args = parseArgs(process.argv.slice(2));
	const { result, misses } = await runBench(args);
	console.log(formatReport(result));
	if (misses.length > 0) {
		console.log(`\n== ${misses.length} worst disagreement spans ==\n`);
		console.log(formatMisses(misses));
	}
	const json = `${JSON.stringify(result, null, "\t")}\n`;
	if (args.json) {
		mkdirSync(path.dirname(path.resolve(args.json)), { recursive: true });
		writeFileSync(args.json, json);
	}
	if (args.save) {
		const dir = path.join(args.repoRoot, CORPUS_ROOT, "results");
		mkdirSync(dir, { recursive: true });
		const suffix =
			(args.detector === "new" && args.mode !== "screen"
				? `-${args.mode}`
				: "") +
			(args.detector === "new" && !args.terminalState ? "-no-osc" : "");
		const file = path.join(dir, `${args.split}-${args.detector}${suffix}.json`);
		writeFileSync(file, json);
		console.log(`\nwrote ${path.relative(args.repoRoot, file)}`);
	}
}

const invokedDirectly =
	process.argv[1] !== undefined &&
	path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
	main().catch((err: unknown) => {
		console.error(err instanceof Error ? err.message : err);
		process.exit(1);
	});
}
