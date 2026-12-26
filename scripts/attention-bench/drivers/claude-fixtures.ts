// Cuts unit-test fixtures for the Claude Code adapter and hook normalizer
// out of the CORPUS split (never held-out):
//
//   npx tsx --tsconfig scripts/tsconfig.tsx.json \
//     scripts/attention-bench/drivers/claude-fixtures.ts
//
// Writes tests/fixtures/attention/claude/screens/<name>.txt + index.json
// (one real viewport per version x true state x how the truth was known,
// plus the instants around user-opened menus and pop-ups) and
// tests/fixtures/attention/claude/hooks.json (one real, unmodified payload
// per hook event x subtype). `truth` in the index is the benchmark label at
// that instant; nothing here asks the adapter what the screen is.
import {
	existsSync,
	mkdirSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Terminal } from "@xterm/headless";
import { frameFromBuffer } from "../../../services/attention/detector/screen-frame.js";
import { deriveLabels } from "../lib/label.js";
import { loadSession } from "../lib/replay.js";

const ROOT = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"../../..",
);
const CORPUS = path.join(ROOT, "benchmarks/attention/corpus/claude");
const OUT = path.join(ROOT, "tests/fixtures/attention/claude");

type ScreenFixture = {
	name: string;
	cliVersion: string;
	session: string;
	atSec: number;
	cols: number;
	rows: number;
	cursorRow: number;
	cursorCol: number;
	term: string;
	truth: string;
	truthBasis: string;
	note: string | null;
};
type HookFixture = {
	name: string;
	cliVersion: string;
	session: string;
	truthAfter: string;
	payload: unknown;
};

const screens: ScreenFixture[] = [];
const screenText = new Map<string, string>();
const hooks = new Map<string, HookFixture & { size: number }>();
const taken = new Set<string>();

function slug(text: string): string {
	return text
		.replace(/[^A-Za-z0-9]+/g, "-")
		.replace(/^-|-$/g, "")
		.toLowerCase();
}

for (const version of existsSync(CORPUS) ? readdirSync(CORPUS).sort() : []) {
	for (const id of readdirSync(path.join(CORPUS, version)).sort()) {
		const dir = path.join(CORPUS, version, id);
		if (!existsSync(path.join(dir, "meta.json"))) continue;
		if (existsSync(path.join(dir, "DRIVER_ERROR.txt"))) continue;
		const session = loadSession(dir);
		const { meta } = session;
		const truth = deriveLabels(session.events, meta, session.endSec).spans;
		const truthAt = (t: number) =>
			truth.find((s) => t >= s.t0 && t < s.t1) ?? null;
		const termTag =
			/@(linux|xterm|screen-256color)/.exec(meta.scenario)?.[1] ??
			"xterm-256color";
		const noColor = meta.scenario.includes("@no-color");
		const termKey = `${termTag}${noColor ? "+no-color" : ""}`;

		// Instants worth a fixture: (time, bucket, note).
		const wanted: { t: number; bucket: string; note: string | null }[] = [];
		const labels = session.events.filter((e) => e.name === "label");
		for (const span of truth) {
			if (span.state === "unknown") continue;
			const length = span.t1 - span.t0;
			if (length < 1.6) continue;
			const label = labels.find(
				(e) => Math.abs((e.ts - meta.startedAtMs) / 1000 - span.t0) < 0.002,
			);
			const tool = (label?.data as { tool?: string } | undefined)?.tool;
			wanted.push({
				t: span.t0 + Math.min(length / 2, 4),
				bucket: `${span.state}-${span.basis}${tool ? `-${tool}` : ""}`,
				note: null,
			});
		}
		for (const e of session.events) {
			if (
				e.kind === "hook" &&
				e.name === "SessionEnd" &&
				meta.scenario.includes("@shell") &&
				(e.data as { reason?: string }).reason !== "clear"
			) {
				wanted.push({
					t: (e.ts - meta.startedAtMs) / 1000 + 3,
					bucket: "exited",
					note: "Claude Code has quit; a shell prompt sits under its last frame",
				});
			}
			if (e.kind !== "driver" || e.name !== "step") continue;
			const step = e.data as { name?: string; data?: Record<string, unknown> };
			const t = (e.ts - meta.startedAtMs) / 1000;
			if (
				step.name === "slash" &&
				/^\/[a-z-]+$/.test(String(step.data?.command)) &&
				step.data?.command !== "/exit"
			) {
				wanted.push({
					t: t + 2.2,
					bucket: `user-menu-${step.data?.command}`,
					note: `the user opened ${step.data?.command}`,
				});
			}
			if (step.name === "dismiss-popup") {
				wanted.push({
					t: t - 0.25,
					bucket: "popup",
					note: "Claude Code's own plugin recommendation pop-up is up",
				});
			}
			if (step.name === "act") {
				const act = step.data as {
					kind?: string;
					variant?: string;
					seconds?: number;
				};
				if (act.kind === "decoy") {
					// The idle prompt right after the agent printed text that
					// looks like a dialog and a spinner.
					const done = labels.find(
						(l) =>
							l.ts > e.ts && (l.data as { state?: string }).state === "done",
					);
					if (done) {
						wanted.push({
							t: (done.ts - meta.startedAtMs) / 1000 + 1.5,
							bucket: `decoy-${(act as { how?: string }).how}`,
							note: "dialog and spinner look-alikes sit in the transcript",
						});
					}
				}
				if (act.kind === "idle" && act.variant && act.variant !== "plain") {
					wanted.push({
						t: t + Math.min((act.seconds ?? 30) / 3, 15) + 4,
						bucket: `idle-${act.variant}`,
						note: `idle at the prompt, variant ${act.variant}`,
					});
				}
			}
		}
		// Hook payloads: one per event x subtype, the smallest seen.
		for (const e of session.events) {
			if (e.kind !== "hook" || e.name === "label") continue;
			const d = (e.data ?? {}) as Record<string, unknown>;
			const sub =
				d.tool_name ??
				d.notification_type ??
				d.source ??
				d.trigger ??
				d.error ??
				d.reason;
			const name = `${e.name}${sub ? `-${slug(String(sub))}` : ""}`;
			const size = JSON.stringify(d).length;
			const current = hooks.get(name);
			if (!current || size < current.size) {
				const after = truthAt((e.ts - meta.startedAtMs) / 1000 + 0.2);
				hooks.set(name, {
					name,
					cliVersion: version,
					session: id,
					truthAfter: after?.state ?? "unknown",
					payload: d,
					size,
				});
			}
		}

		const todo = wanted
			.filter((w) => !taken.has(`${version}|${termKey}|${w.bucket}`))
			.sort((a, b) => a.t - b.t);
		if (todo.length === 0) continue;
		const term = new Terminal({
			cols: meta.cols,
			rows: meta.rows,
			scrollback: 200,
			allowProposedApi: true,
			logLevel: "off",
		});
		const core = (term as unknown as { _core: { writeSync(d: string): void } })
			._core;
		let ci = 0;
		for (const w of todo) {
			const key = `${version}|${termKey}|${w.bucket}`;
			if (taken.has(key)) continue;
			while (ci < session.cast.length && session.cast[ci][0] <= w.t) {
				const [, kind, data] = session.cast[ci++];
				if (kind === "o") core.writeSync(data);
				else if (kind === "r") {
					const m = /^(\d+)x(\d+)$/.exec(data);
					if (m) term.resize(Number(m[1]), Number(m[2]));
				}
			}
			const span = truthAt(w.t);
			if (!span || span.state === "unknown") continue;
			// Not within 0.6 s of a label change: the screen and the label
			// swap within a frame or two of each other, so a cut that close
			// to the edge is not a fair example of either state.
			if (w.t - span.t0 < 0.6 || span.t1 - w.t < 0.6) continue;
			taken.add(key);
			const frame = frameFromBuffer(term.buffer.active, {
				cols: term.cols,
				rows: term.rows,
			});
			const name = slug(
				`${version}-${termKey === "xterm-256color" ? "" : termKey}-${w.bucket}`,
			);
			screens.push({
				name,
				cliVersion: version,
				session: id,
				atSec: Math.round(w.t * 100) / 100,
				cols: term.cols,
				rows: term.rows,
				cursorRow: frame.cursorRow,
				cursorCol: frame.cursorCol,
				term: termKey,
				truth: span.state,
				truthBasis: span.basis,
				note: w.note,
			});
			screenText.set(name, `${frame.lines.join("\n")}\n`);
		}
		term.dispose();
	}
}

rmSync(path.join(OUT, "screens"), { recursive: true, force: true });
mkdirSync(path.join(OUT, "screens"), { recursive: true });
for (const [name, text] of screenText) {
	writeFileSync(path.join(OUT, "screens", `${name}.txt`), text);
}
screens.sort((a, b) => a.name.localeCompare(b.name));
writeFileSync(
	path.join(OUT, "screens", "index.json"),
	`${JSON.stringify(screens, null, "\t")}\n`,
);
const hookList = [...hooks.values()]
	.map(({ size: _size, ...rest }) => rest)
	.sort((a, b) => a.name.localeCompare(b.name));
writeFileSync(
	path.join(OUT, "hooks.json"),
	`${JSON.stringify(hookList, null, "\t")}\n`,
);
console.log(
	`${screens.length} screens, ${hookList.length} hook payloads -> ${OUT}`,
);
