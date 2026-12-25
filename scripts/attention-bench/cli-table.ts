// One row per CLI on the CORPUS split: its own adapter (screen only), the
// generic fallback adapter on the same recordings (what a user of an
// unlisted CLI gets), and screen+hooks where a hook normalizer exists.
//
//   npx tsx --tsconfig scripts/tsconfig.tsx.json scripts/attention-bench/cli-table.ts opencode copilot …
//
// Corpus only by construction: the held-out split is the checker's.
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CORPUS_ROOT } from "./lib/format.js";
import { deriveLabels } from "./lib/label.js";
import {
	type LoadedSession,
	type ReplayMode,
	loadNormalizers,
	loadSession,
	replaySession,
} from "./lib/replay.js";
import { type SessionScore, aggregate, scoreSession } from "./lib/score.js";

const ROOT = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"../..",
);

function sessions(cli: string): LoadedSession[] {
	const base = path.join(ROOT, CORPUS_ROOT, "corpus", cli);
	if (!existsSync(base)) return [];
	const out: LoadedSession[] = [];
	for (const version of readdirSync(base)) {
		for (const id of readdirSync(path.join(base, version))) {
			const dir = path.join(base, version, id);
			if (
				!existsSync(path.join(dir, "meta.json")) ||
				!existsSync(path.join(dir, "session.cast")) ||
				existsSync(path.join(dir, "DRIVER_ERROR.txt"))
			) {
				continue;
			}
			out.push(loadSession(dir));
		}
	}
	return out;
}

async function score(
	all: readonly LoadedSession[],
	mode: ReplayMode,
	asGeneric: boolean,
): Promise<string> {
	const scores: SessionScore[] = [];
	for (const session of all) {
		const labels = deriveLabels(session.events, session.meta, session.endSec);
		if (!labels.spans.some((s) => s.state !== "unknown")) continue;
		// An id no adapter claims makes the replay fall back to the generic one.
		const replayed = asGeneric
			? { ...session, meta: { ...session.meta, cli: "unlisted-cli" } }
			: session;
		const replay = await replaySession(replayed, { mode });
		scores.push(scoreSession(session.meta, labels.spans, replay.timeline));
	}
	if (scores.length === 0) return "-";
	const a = aggregate(scores);
	const pct = (v: number | null) =>
		v === null ? "-" : `${(v * 100).toFixed(2)}%`;
	const sec = (v: number | null) => (v === null ? "-" : `${v.toFixed(2)}s`);
	return [
		`n=${a.sessions}`,
		`${a.agentHours.toFixed(2)}h`,
		`agree ${pct(a.agreementStrict)} (+2s ${pct(a.agreementGrace)})`,
		`false-wait ${a.falseWaiting}`,
		`missed-wait ${a.missedWaiting}/${a.waitingIntervals}`,
		`delay p50 ${sec(a.delay.all.medianSec)} p95 ${sec(a.delay.all.p95Sec)}`,
		`unmatched ${a.delay.all.unmatched}/${a.delay.all.transitions}`,
	].join(" | ");
}

async function main(): Promise<void> {
	for (const cli of process.argv.slice(2)) {
		const all = sessions(cli);
		const versions = [...new Set(all.map((s) => s.meta.cliVersion))].sort();
		const tier = all[0]?.meta.tier ?? "-";
		process.stdout.write(
			`\n## ${cli}  [${tier}]  versions: ${versions.join(", ")}\n`,
		);
		process.stdout.write(
			`adapter/screen      ${await score(all, "screen", false)}\n`,
		);
		if ((await loadNormalizers(cli)).hook) {
			process.stdout.write(
				`adapter/screen+hooks ${await score(all, "screen+hooks", false)}\n`,
			);
			process.stdout.write(
				`hooks only          ${await score(all, "hooks", false)}\n`,
			);
		}
		process.stdout.write(
			`generic/screen      ${await score(all, "screen", true)}\n`,
		);
	}
}

void main().then(() => process.exit(0));
