// Builds the try-it page under benchmarks/attention/page/: bundles the pure
// detector for the browser, runs the bench (new detector and the old regex
// baseline) and writes data.json plus a few sample recordings to replay.
//
//   npx tsx --tsconfig scripts/tsconfig.tsx.json scripts/attention-bench/build-page.ts
import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { AGENT_ADAPTERS } from "../../services/attention/detector/index.js";
import { CORPUS_ROOT, type SessionEvent, type SessionMeta } from "./lib/format.js";
import { deriveLabels } from "./lib/label.js";
import type { BenchResult } from "./lib/report.js";
import type { Aggregate } from "./lib/score.js";

// esbuild is not a direct dependency; borrow the copy vite ships with.
const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("vite"))("esbuild") as {
	build(options: Record<string, unknown>): Promise<unknown>;
};

const root = process.cwd();
const pageDir = path.join(root, CORPUS_ROOT, "page");
const tmp = path.join(pageDir, ".tmp");
const TIER_LABEL: Record<string, string> = {
	"real-model": "real model",
	"scripted-model": "real CLI, scripted model",
	"no-login": "real CLI, sign-in screens only",
};
const MAX_SAMPLE_BYTES = 450_000;
const SAMPLES_PER_CLI = 3;

function bench(split: string, detector: string): BenchResult | null {
	const out = path.join(tmp, `${split}-${detector}.json`);
	try {
		execFileSync(
			"npx",
			["tsx", "--tsconfig", "scripts/tsconfig.tsx.json", "scripts/attention-bench/bench.ts", "--split", split, "--detector", detector, "--json", out],
			{ cwd: root, stdio: "pipe" },
		);
		return JSON.parse(readFileSync(out, "utf8")) as BenchResult;
	} catch (err) {
		console.error(`bench ${split}/${detector} failed: ${String(err).slice(0, 400)}`);
		return null;
	}
}

function versionsOf(split: string, cli: string): string {
	const dir = path.join(root, CORPUS_ROOT, split, cli);
	if (!existsSync(dir)) return "";
	const v = readdirSync(dir).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
	return v.length <= 3 ? v.join(", ") : `${v[0]} … ${v[v.length - 1]} (${v.length})`;
}

function label(cli: string): string {
	return AGENT_ADAPTERS.find((a) => a.id === cli)?.label ?? `${cli} (generic reader)`;
}

function row(split: string, cli: string, a: Aggregate, old: Aggregate | undefined) {
	return {
		cli,
		label: label(cli),
		versions: versionsOf(split, cli),
		sessions: a.sessions,
		hours: a.agentHours,
		agreement: a.agreementStrict,
		agreementGrace: a.agreementGrace,
		falseWaiting: a.falseWaiting,
		falsePer1000h: a.falseWaitingPer1000h,
		missed: a.waitingIntervals ? a.missedWaitingShare : null,
		p95: a.delay.all.p95Sec,
		oldAgreement: old?.agreementStrict ?? null,
		oldFalseWaiting: old?.falseWaiting ?? null,
	};
}

function views(split: string, splitLabel: string, neu: BenchResult | null, old: BenchResult | null) {
	const out = [];
	for (const tier of neu?.tiers ?? []) {
		const oldTier = old?.tiers.find((t) => t.tier === tier.tier);
		const rows = Object.entries(tier.byCli)
			.map(([cli, a]) => row(split, cli, a, oldTier?.byCli[cli]))
			.sort((x, y) => y.hours - x.hours);
		out.push({
			id: `${split}-${tier.tier}`,
			label: `${splitLabel} · ${TIER_LABEL[tier.tier]}`,
			tier: tier.tier,
			split,
			overall: row(split, "all", tier.overall, oldTier?.overall),
			rows,
			note:
				tier.tier === "real-model"
					? "Real CLI, real model, real login. Only this tier counts toward the targets. Truth comes from the agent's hooks and the recording script's own keystrokes, never from the detector."
					: tier.tier === "scripted-model"
						? "The real CLI binary, driven by a scripted stand-in for the model API. The screens are real, the conversation is not, so these numbers only show that the screen readers work; they are not proof of accuracy."
						: "The real CLI with no login: its onboarding and sign-in screens only.",
		});
	}
	return out;
}

function pickSamples() {
	const samples: { file: string; label: string }[] = [];
	const corpus = path.join(root, CORPUS_ROOT, "corpus");
	if (!existsSync(corpus)) return samples;
	const outDir = path.join(pageDir, "samples");
	rmSync(outDir, { recursive: true, force: true });
	mkdirSync(outDir, { recursive: true });
	const order = ["claude", "codex", "antigravity", "gemini"];
	const rank = (c: string) => (order.indexOf(c) + 1 || 99);
	for (const cli of readdirSync(corpus).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))) {
		const seen = new Set<string>();
		let taken = 0;
		const versions = readdirSync(path.join(corpus, cli)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
		for (const version of versions) {
			for (const id of readdirSync(path.join(corpus, cli, version)).sort()) {
				if (taken >= SAMPLES_PER_CLI) break;
				const dir = path.join(corpus, cli, version, id);
				const castFile = path.join(dir, "session.cast");
				if (!existsSync(castFile) || existsSync(path.join(dir, "DRIVER_ERROR.txt"))) continue;
				if (statSync(castFile).size > MAX_SAMPLE_BYTES) continue;
				const meta = JSON.parse(readFileSync(path.join(dir, "meta.json"), "utf8")) as SessionMeta;
				if (seen.has(meta.scenario) || meta.durationSec > 240) continue;
				const events = readFileSync(path.join(dir, "events.jsonl"), "utf8")
					.split("\n")
					.filter(Boolean)
					.map((l) => JSON.parse(l) as SessionEvent);
				const labels = deriveLabels(events, meta, meta.durationSec).spans;
				if (!labels.some((s) => s.state === "waiting")) continue;
				seen.add(meta.scenario);
				taken++;
				const cast = readFileSync(castFile, "utf8")
					.split("\n")
					.slice(1)
					.filter(Boolean)
					.map((l) => JSON.parse(l) as [number, string, string])
					.filter((e) => e[1] !== "i");
				const file = `samples/${id}.json`;
				writeFileSync(
					path.join(pageDir, file),
					JSON.stringify({
						meta: { cli: meta.cli, cliVersion: meta.cliVersion, scenario: meta.scenario, cols: meta.cols, rows: meta.rows, durationSec: meta.durationSec, tierLabel: TIER_LABEL[meta.tier] },
						labels: labels.map((s) => ({ t0: s.t0, t1: s.t1, state: s.state })),
						cast,
					}),
				);
				samples.push({ file, label: `${label(cli)} ${meta.cliVersion} · ${meta.scenario} · ${Math.round(meta.durationSec)} s · ${TIER_LABEL[meta.tier]}` });
			}
		}
	}
	return samples;
}

async function main() {
	mkdirSync(tmp, { recursive: true });
	await build({
		entryPoints: [path.join(pageDir, "src/entry.ts")],
		bundle: true,
		format: "esm",
		target: "es2022",
		outfile: path.join(pageDir, "detector.js"),
	});
	const corpusNew = bench("corpus", "new");
	const corpusOld = bench("corpus", "legacy-last");
	const heldNew = bench("heldout", "new");
	const heldOld = bench("heldout", "legacy-last");
	const all = [
		...views("heldout", "Held out", heldNew, heldOld),
		...views("corpus", "Tuning set", corpusNew, corpusOld),
	].sort((a, b) => Number(b.tier === "real-model") - Number(a.tier === "real-model"));
	const head = all.find((v) => v.tier === "real-model" && v.split === "heldout") ?? all.find((v) => v.tier === "real-model");
	const sessions = (corpusNew?.sessions.found ?? 0) + (heldNew?.sessions.found ?? 0);
	const clis = new Set(all.flatMap((v) => v.rows.map((r) => r.cli)));
	const notes = JSON.parse(readFileSync(path.join(pageDir, "notes.json"), "utf8")) as { needs: unknown; built: unknown };
	const data = {
		updatedAt: new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC",
		branch: execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: root }).toString().trim(),
		headline: head ? head.overall : null,
		headlineNote: head
			? `Headline numbers: ${head.label}, ${head.overall.sessions} sessions, ${head.overall.hours.toFixed(2)} agent-hours, screen reading only. ${head.split === "heldout" ? "These recordings were never used to tune the readers." : "These recordings were also used to tune the readers, so treat them as an upper bound."}`
			: "No real-model recordings have been scored yet.",
		totals: { sessions, clis: clis.size },
		views: all,
		samples: pickSamples(),
		...notes,
	};
	writeFileSync(path.join(pageDir, "data.json"), JSON.stringify(data));
	rmSync(tmp, { recursive: true, force: true });
	console.log(`page built: ${sessions} sessions, ${clis.size} CLIs, ${data.samples.length} samples, headline ${head?.label ?? "none"}`);
}
void main();
