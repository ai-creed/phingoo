// Reads recorded sessions from `<root>/<split>/<cli>/<version>/<id>/`:
//
//   session.cast   asciicast v2: a header line, then [seconds, code, data], with
//                  "o" for output, "i" for typed keys and "r" for a resize
//   events.jsonl   the recorder's own observations, one object per line
//   meta.json      versions, terminal size and start time
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { AttentionProvider } from "../../../services/attention/types.js";

export type CastEvent = [number, "o" | "i" | "r", string];

export type SessionEvent = {
	ts: number;
	kind: string;
	name: string;
	data?: unknown;
};

export type Split = "corpus" | "heldout";

const TIERS = ["real-model", "scripted-model", "no-login"] as const;
/** What answered the CLI while it was recorded. */
export type Tier = (typeof TIERS)[number];

export type RecordedSession = {
	id: string;
	provider: AttentionProvider;
	cliVersion: string;
	split: Split;
	tier: Tier;
	purpose: "development" | "regression";
	/** Epoch ms; event timestamps are on this clock. */
	startedAtMs: number;
	/** Length of the recording, in ms since its start. */
	endMs: number;
	cast: CastEvent[];
	events: SessionEvent[];
	cols: number;
	rows: number;
};

export type Skipped = { id: string; reason: string };

const SPLITS: readonly Split[] = ["corpus", "heldout"];
/** On a busier host the CLI paints and the recorder notes things seconds late. */
const MAX_LOAD_PER_CPU = 2;
/**
 * The CPU count of the host that made the recordings which did not note one.
 * The evaluating machine's would make the skip set depend on where it runs.
 */
export const RECORDING_HOST_CPUS = 10;

/** Why a session is left out; the message is the reason reported. */
class Skip extends Error {}

function folders(dir: string): string[] {
	if (!existsSync(dir)) return [];
	return readdirSync(dir, { withFileTypes: true })
		.filter((e) => e.isDirectory() && !e.name.startsWith("."))
		.map((e) => e.name)
		.sort();
}

function readText(dir: string, file: string): string {
	try {
		return readFileSync(join(dir, file), "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			throw new Skip(`missing ${file}`);
		}
		throw new Skip(`unreadable ${file}`);
	}
}

function parse(text: string, file: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		throw new Skip(`damaged ${file}`);
	}
}

function jsonLines(dir: string, file: string): unknown[] {
	return readText(dir, file)
		.split("\n")
		.filter((line) => line.trim() !== "")
		.map((line) => parse(line, file));
}

type Meta = {
	cliVersion: string;
	tier: Tier;
	cols: number;
	rows: number;
	startedAtMs: number;
	durationSec: number;
};

function readMeta(dir: string, provider: AttentionProvider): Meta {
	const meta = parse(readText(dir, "meta.json"), "meta.json") as
		| (Partial<Meta> & { cli?: unknown })
		| null;
	const numbers = [meta?.cols, meta?.rows, meta?.startedAtMs];
	if (
		meta?.cli !== provider ||
		typeof meta.cliVersion !== "string" ||
		!numbers.every((n) => typeof n === "number" && n > 0)
	) {
		throw new Skip("damaged meta.json");
	}
	if (!TIERS.includes(meta.tier as Tier)) {
		throw new Skip("unknown recording tier");
	}
	return { ...meta, durationSec: Number(meta.durationSec) || 0 } as Meta;
}

function readCast(dir: string): CastEvent[] {
	const [header, ...lines] = jsonLines(dir, "session.cast");
	if ((header as { version?: unknown } | undefined)?.version !== 2) {
		throw new Skip("unsupported cast version");
	}
	for (const line of lines) {
		if (
			!Array.isArray(line) ||
			typeof line[0] !== "number" ||
			typeof line[2] !== "string"
		) {
			throw new Skip("damaged session.cast");
		}
		if (line[1] !== "o" && line[1] !== "i" && line[1] !== "r") {
			throw new Skip("unsupported cast event");
		}
		if (line[1] === "r" && !/^\d+x\d+$/.test(line[2])) {
			throw new Skip("damaged session.cast");
		}
	}
	return lines as CastEvent[];
}

function readEvents(dir: string): SessionEvent[] {
	const events = jsonLines(dir, "events.jsonl") as (SessionEvent | null)[];
	for (const e of events) {
		if (
			typeof e?.ts !== "number" ||
			typeof e.kind !== "string" ||
			typeof e.name !== "string"
		) {
			throw new Skip("damaged events.jsonl");
		}
	}
	return events as SessionEvent[];
}

function overloaded(
	events: readonly SessionEvent[],
	recordingCpus: number,
): boolean {
	const load = events
		.filter((e) => e.kind === "driver" && e.name === "machine-load")
		.at(-1)?.data as
		| { atStart?: number; atEnd?: number; cpus?: number }
		| undefined;
	if (!load) return false;
	const limit = MAX_LOAD_PER_CPU * (load.cpus || recordingCpus);
	return Math.max(load.atStart ?? 0, load.atEnd ?? 0) > limit;
}

function readSession(
	dir: string,
	id: string,
	provider: AttentionProvider,
	split: Split,
	recordingCpus: number,
): RecordedSession {
	// A recorder that lost control of the CLI may have labelled the wrong screen.
	if (existsSync(join(dir, "DRIVER_ERROR.txt"))) {
		throw new Skip("driver error (labels untrusted)");
	}
	const meta = readMeta(dir, provider);
	const events = readEvents(dir);
	if (overloaded(events, recordingCpus)) {
		throw new Skip("host load above twice the CPU count");
	}
	const cast = readCast(dir);
	return {
		id,
		provider,
		cliVersion: meta.cliVersion,
		split,
		tier: meta.tier,
		purpose: split === "heldout" ? "regression" : "development",
		startedAtMs: meta.startedAtMs,
		endMs: Math.max(meta.durationSec, cast.at(-1)?.[0] ?? 0) * 1000,
		cast,
		events,
		cols: meta.cols,
		rows: meta.rows,
	};
}

function isProvider(cli: string): cli is AttentionProvider {
	return cli === "claude" || cli === "codex";
}

export function loadCorpus(
	root: string,
	f: {
		split?: Split;
		provider?: AttentionProvider;
		/** For recordings that noted none. */
		recordingCpus?: number;
	},
): { sessions: RecordedSession[]; skipped: Skipped[] } {
	if (!SPLITS.some((split) => existsSync(join(root, split)))) {
		throw new Error(`no recordings under ${root}`);
	}
	const sessions: RecordedSession[] = [];
	const skipped: Skipped[] = [];
	for (const split of f.split ? [f.split] : SPLITS) {
		for (const cli of folders(join(root, split))) {
			if (f.provider && cli !== f.provider) continue;
			for (const version of folders(join(root, split, cli))) {
				for (const name of folders(join(root, split, cli, version))) {
					// Another version may have a recording of the same name.
					const id = `${cli}/${version}/${name}`;
					if (!isProvider(cli)) {
						skipped.push({ id, reason: "unsupported CLI" });
						continue;
					}
					const dir = join(root, split, cli, version, name);
					try {
						const cpus = f.recordingCpus ?? RECORDING_HOST_CPUS;
						sessions.push(readSession(dir, id, cli, split, cpus));
					} catch (error) {
						if (!(error instanceof Skip)) throw error;
						skipped.push({ id, reason: error.message });
					}
				}
			}
		}
	}
	return { sessions, skipped };
}
