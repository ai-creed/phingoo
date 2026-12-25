// Cuts the screens the e2e stand-in agent draws
// (tests/e2e/fixtures/fake-claude-tui.mjs) out of ONE real recording in the
// corpus, so the app's e2e exercises the detector on screens Claude Code
// really drew rather than on a transcription.
//
//   npx tsx --tsconfig scripts/tsconfig.tsx.json \
//     scripts/attention-bench/cut-e2e-screens.ts
//
// Reads benchmarks/attention/corpus only (never heldout). Each screen is the
// rendered viewport at one instant of the recording (text only — colours and
// attributes are not kept), and is cut inside a span whose ground-truth label
// in events.jsonl is the state the e2e expects. The script refuses to write a
// screen the Claude adapter reads differently from that label.
import { writeFileSync } from "node:fs";
import path from "node:path";
import { Terminal } from "@xterm/headless";
import { resolveAdapter } from "../../services/attention/detector/adapters/index.js";
import { frameFromBuffer } from "../../services/attention/detector/screen-frame.js";
import { CORPUS_ROOT } from "./lib/format.js";
import { loadSession } from "./lib/replay.js";

const RECORDING = "corpus/claude/2.1.118/claude-2.1.118-b3a0";
const OUT = "tests/e2e/fixtures/claude-real-screens.json";

// Seconds into the recording, with the label that holds there (events.jsonl:
// waiting 186.39-199.41 on hook.PermissionRequest for Bash, working until
// hook.Stop at 200.15, done afterwards).
const CUTS = [
	{ name: "permission", atSec: 195, truth: "waiting" },
	{ name: "working", atSec: 199.8, truth: "working" },
	{ name: "idle", atSec: 202, truth: "done" },
] as const;

async function main(): Promise<void> {
	const session = loadSession(path.join(CORPUS_ROOT, RECORDING));
	const { meta } = session;
	if (meta.tier !== "real-model") {
		throw new Error(`${meta.id} is ${meta.tier}, not a real-model recording`);
	}
	const term = new Terminal({
		cols: meta.cols,
		rows: meta.rows,
		scrollback: 2000,
		allowProposedApi: true,
	});
	const write = (data: string) =>
		new Promise<void>((resolve) => term.write(data, resolve));
	const adapter = resolveAdapter("claude", "claude");

	const screens: Record<string, unknown> = {};
	let next = 0;
	for (const cut of CUTS) {
		for (; next < session.cast.length; next++) {
			const [t, kind, data] = session.cast[next];
			if (t > cut.atSec) break;
			if (kind === "o") await write(data);
			if (kind === "r") {
				const [cols, rows] = data.split("x").map(Number);
				term.resize(cols, rows);
			}
		}
		const buffer = term.buffer.active;
		const frame = frameFromBuffer(
			buffer,
			{ cols: term.cols, rows: term.rows },
			{ title: null, altScreen: buffer.type === "alternate" },
		);
		const reading = adapter.readScreen(frame);
		if (reading.state !== cut.truth) {
			throw new Error(
				`${cut.name} @${cut.atSec}s: labelled ${cut.truth}, adapter reads ${reading.state} (${reading.rule})`,
			);
		}
		const lines = [...frame.lines];
		while (lines.length > 0 && lines[lines.length - 1].trim() === "") {
			lines.pop();
		}
		screens[cut.name] = {
			atSec: cut.atSec,
			truth: cut.truth,
			rule: reading.rule,
			lines,
		};
	}

	const fixture = {
		source: {
			recording: `${CORPUS_ROOT}/${RECORDING}`,
			cli: meta.cli,
			cliVersion: meta.cliVersion,
			tier: meta.tier,
			scenario: meta.scenario,
			cols: meta.cols,
			rows: meta.rows,
			generatedBy: "scripts/attention-bench/cut-e2e-screens.ts",
			note: "Rendered viewport text at the given instants; colours not kept.",
		},
		screens,
	};
	writeFileSync(OUT, `${JSON.stringify(fixture, null, "\t")}\n`);
	console.log(`wrote ${OUT} from ${meta.id} (${meta.cli} ${meta.cliVersion})`);
}

void main();
