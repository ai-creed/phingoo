// Label audit for recorded Claude Code sessions.
//
//   npx tsx --tsconfig scripts/tsconfig.tsx.json \
//     scripts/attention-bench/drivers/claude-audit.ts [--apply]
//
// Checks events.jsonl of every Claude session (both splits) against
// mechanical rules that say a session's LABELS are not ground truth, and
// with --apply marks such a session with DRIVER_ERROR.txt (the bench skips
// marked sessions; nothing is deleted). It looks only at hook/label events,
// never at the screen recording or at any detector output, and for the
// held-out split it prints counts only.
//
// Rule 1 (first driver build): a Stop hook that reported running
// `background_tasks` was labelled `done`, although Claude resumes by itself
// when the background agent finishes. The fixed driver labels that gap
// `unknown`.
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"../../..",
);
const apply = process.argv.includes("--apply");

type Event = { kind?: string; name?: string; data?: Record<string, unknown> };

function audit(file: string): string | null {
	let stopWithBackground = false;
	for (const line of readFileSync(file, "utf8").split("\n")) {
		if (!line.trim()) continue;
		let e: Event;
		try {
			e = JSON.parse(line) as Event;
		} catch {
			continue;
		}
		if (e.name === "label" && stopWithBackground) {
			if (e.data?.state === "done" && e.data?.basis === "hook.Stop") {
				return "label audit: Stop with running background tasks was labelled done";
			}
			stopWithBackground = false;
		}
		if (e.kind === "hook" && e.name === "Stop") {
			const tasks = e.data?.background_tasks;
			stopWithBackground = Array.isArray(tasks) && tasks.length > 0;
		}
	}
	return null;
}

for (const split of ["corpus", "heldout"]) {
	const base = path.join(ROOT, "benchmarks/attention", split, "claude");
	let checked = 0;
	const flagged: string[] = [];
	for (const version of existsSync(base) ? readdirSync(base) : []) {
		for (const id of readdirSync(path.join(base, version))) {
			const dir = path.join(base, version, id);
			const events = path.join(dir, "events.jsonl");
			if (!existsSync(path.join(dir, "meta.json")) || !existsSync(events))
				continue;
			if (existsSync(path.join(dir, "DRIVER_ERROR.txt"))) continue;
			checked++;
			const problem = audit(events);
			if (!problem) continue;
			flagged.push(id);
			if (apply)
				writeFileSync(path.join(dir, "DRIVER_ERROR.txt"), `${problem}\n`);
		}
	}
	console.log(
		`${split}: ${checked} checked, ${flagged.length} flagged${apply ? " and marked" : ""}${split === "corpus" && flagged.length ? `: ${flagged.join(", ")}` : ""}`,
	);
}
