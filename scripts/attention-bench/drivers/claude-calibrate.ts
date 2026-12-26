// Calibration aid for adapters/claude.ts (corpus split only, never held-out).
//
//   npx tsx --tsconfig scripts/tsconfig.tsx.json \
//     scripts/attention-bench/drivers/claude-calibrate.ts [--show <rule> [--truth <state>]] [--limit 5]
//
// Replays every corpus recording of Claude Code frame by frame and compares
// the adapter's RAW screen reading (before settle times) with the true
// state. Prints, per (true state, reading rule): total seconds, number of
// contiguous runs and the longest run. The longest run of a wrong reading is
// what a settle time has to outlast; `--show` prints example screens.
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Terminal } from "@xterm/headless";
import { readClaudeScreen } from "../../../services/attention/detector/adapters/claude.js";
import { frameFromBuffer } from "../../../services/attention/detector/screen-frame.js";
import { deriveLabels } from "../lib/label.js";
import { loadSession } from "../lib/replay.js";

const ROOT = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"../../..",
);
const CORPUS = path.join(ROOT, "benchmarks/attention/corpus/claude");
const arg = (name: string) => {
	const i = process.argv.indexOf(`--${name}`);
	return i >= 0 ? process.argv[i + 1] : null;
};
const showRule = arg("show");
const showTruth = arg("truth");
const limit = Number(arg("limit") ?? 5);
const minRun = Number(arg("min-run") ?? 0);
const only = arg("session");

type Run = {
	key: string;
	seconds: number;
	session: string;
	at: number;
	screen: string[];
};
const totals = new Map<
	string,
	{ seconds: number; runs: number; longest: number; where: string }
>();
const shown: Run[] = [];

for (const version of existsSync(CORPUS) ? readdirSync(CORPUS) : []) {
	for (const id of readdirSync(path.join(CORPUS, version))) {
		if (only && !id.includes(only)) continue;
		const dir = path.join(CORPUS, version, id);
		if (!existsSync(path.join(dir, "meta.json"))) continue;
		if (existsSync(path.join(dir, "DRIVER_ERROR.txt"))) continue;
		const session = loadSession(dir);
		const truth = deriveLabels(
			session.events,
			session.meta,
			session.endSec,
		).spans;
		const term = new Terminal({
			cols: session.meta.cols,
			rows: session.meta.rows,
			scrollback: 200,
			allowProposedApi: true,
			logLevel: "off",
		});
		const core = (term as unknown as { _core: { writeSync(d: string): void } })
			._core;
		let ci = 0;
		let open: Run | null = null;
		const close = (t: number) => {
			if (!open) return;
			open.seconds = t - open.at;
			const cur = totals.get(open.key) ?? {
				seconds: 0,
				runs: 0,
				longest: 0,
				where: "",
			};
			cur.seconds += open.seconds;
			cur.runs++;
			if (open.seconds > cur.longest) {
				cur.longest = open.seconds;
				cur.where = `${id}@${open.at.toFixed(1)}`;
			}
			totals.set(open.key, cur);
			if (
				showRule &&
				open.key.endsWith(` ${showRule}`) &&
				(!showTruth || open.key.startsWith(`${showTruth} `)) &&
				open.seconds >= minRun
			) {
				shown.push(open);
			}
			open = null;
		};
		for (let t = 0; t <= session.endSec; t += 0.05) {
			while (ci < session.cast.length && session.cast[ci][0] <= t) {
				const [, kind, data] = session.cast[ci++];
				if (kind === "o") core.writeSync(data);
				else if (kind === "r") {
					const m = /^(\d+)x(\d+)$/.exec(data);
					if (m) term.resize(Number(m[1]), Number(m[2]));
				}
			}
			const span = truth.find((s) => t >= s.t0 && t < s.t1);
			const state = span?.state ?? "unknown";
			if (state === "unknown") {
				close(t);
				continue;
			}
			const frame = frameFromBuffer(term.buffer.active, {
				cols: term.cols,
				rows: term.rows,
			});
			const reading = readClaudeScreen(frame);
			const key = `${state} ${reading.rule}`;
			if (!open || open.key !== key) {
				close(t);
				open = {
					key,
					seconds: 0,
					session: id,
					at: t,
					screen: [...frame.lines],
				};
			}
		}
		close(session.endSec);
		term.dispose();
	}
}

const rows = [...totals.entries()].sort((a, b) => a[0].localeCompare(b[0]));
console.log(
	"true-state rule                         seconds   runs  longest  where",
);
for (const [key, v] of rows) {
	console.log(
		`${key.padEnd(40)} ${v.seconds.toFixed(1).padStart(8)} ${String(v.runs).padStart(6)} ${v.longest.toFixed(2).padStart(8)}  ${v.where}`,
	);
}
shown.sort((a, b) => b.seconds - a.seconds);
for (const run of shown.slice(0, limit)) {
	console.log(
		`\n=== ${run.key}  ${run.session} @${run.at.toFixed(2)}s for ${run.seconds.toFixed(2)}s`,
	);
	const lines = [...run.screen];
	while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
	console.log(lines.slice(-Number(arg("lines") ?? 22)).join("\n"));
}
