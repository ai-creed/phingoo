import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type {
	CastEvent,
	RecordedSession,
	SessionEvent,
} from "../../../../scripts/attention-eval/lib/corpus";
import type {
	AttentionProvider,
	ScreenFrame,
} from "../../../../services/attention/types";
import { loadIndex, loadScreen } from "../../attention/screen/load-screen";

export const STARTED_AT_MS = 1_700_000_000_000;

export function screen(provider: AttentionProvider, name: string): ScreenFrame {
	const fixture = loadIndex(provider).find((f) => f.name === name);
	if (!fixture) throw new Error(`no fixture ${name}`);
	return loadScreen(provider, fixture);
}

/** Bytes that draw `frame` on a cleared terminal of the same size. */
export function paint(frame: ScreenFrame): string {
	const title = frame.title === null ? "" : `\x1b]2;${frame.title}\x07`;
	const cursor = `\x1b[${frame.cursorRow + 1};${frame.cursorCol + 1}H`;
	return `${title}\x1b[2J\x1b[H${frame.lines.join("\r\n")}${cursor}`;
}

export function setTitle(title: string): string {
	return `\x1b]2;${title}\x07`;
}

export function label(
	atMs: number,
	state: string,
	basis: string,
): SessionEvent {
	return {
		ts: STARTED_AT_MS + atMs,
		kind: "driver",
		name: "label",
		data: { state, basis },
	};
}

export function exit(atMs: number, exitCode: number | null): SessionEvent {
	return {
		ts: STARTED_AT_MS + atMs,
		kind: "exit",
		name: "exit",
		data: { exitCode },
	};
}

export function machineLoad(
	atStart: number,
	atEnd: number,
	cpus?: number,
): SessionEvent {
	return {
		ts: STARTED_AT_MS,
		kind: "driver",
		name: "machine-load",
		data: { atStart, atEnd, cpus },
	};
}

export function session(o: Partial<RecordedSession> = {}): RecordedSession {
	return {
		id: "session-1",
		provider: "claude",
		cliVersion: "2.1.352",
		split: "corpus",
		tier: "real-model",
		purpose: "development",
		startedAtMs: STARTED_AT_MS,
		endMs: 10_000,
		cast: [],
		events: [],
		cols: 120,
		rows: 40,
		...o,
	};
}

export type StoredSession = {
	split?: "corpus" | "heldout";
	cli?: string;
	version?: string;
	id?: string;
	cols?: number;
	rows?: number;
	durationSec?: number;
	/** Written to meta.json as is; null leaves it out. */
	tier?: string | null;
	cast?: CastEvent[];
	events?: SessionEvent[];
};

export function corpusRoot(): string {
	return mkdtempSync(join(tmpdir(), "corpus-"));
}

/** Writes one session folder as a recorder leaves it and returns its path. */
export function storeSession(root: string, s: StoredSession = {}): string {
	const {
		split = "corpus",
		cli = "claude",
		version = "2.1.352",
		id = "session-1",
		cols = 120,
		rows = 40,
		durationSec = 10,
		tier = "real-model",
		cast = [],
		events = [],
	} = s;
	const dir = join(root, split, cli, version, id);
	mkdirSync(dir, { recursive: true });
	const lines = (values: unknown[]) =>
		values.map((value) => `${JSON.stringify(value)}\n`).join("");
	writeFileSync(
		join(dir, "meta.json"),
		JSON.stringify({
			id,
			cli,
			cliVersion: version,
			cols,
			rows,
			startedAtMs: STARTED_AT_MS,
			durationSec,
			tier: tier ?? undefined,
		}),
	);
	writeFileSync(
		join(dir, "session.cast"),
		lines([{ version: 2, width: cols, height: rows }, ...cast]),
	);
	writeFileSync(join(dir, "events.jsonl"), lines(events));
	return dir;
}
