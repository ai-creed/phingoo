import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Terminal } from "@xterm/headless";
import type { AgentRunState } from "../../../shared/models/agent-run-state.js";
import {
	adapterById,
	genericAdapter,
} from "../../../services/attention/detector/adapters/index.js";
import { AgentStateDetector } from "../../../services/attention/detector/detector.js";
import { frameFromBuffer } from "../../../services/attention/detector/screen-frame.js";
import {
	TERMINAL_STATE_OSC,
	TerminalStateReader,
} from "../../../services/attention/detector/terminal-state.js";
import type {
	AgentAdapter,
	AgentSignal,
} from "../../../services/attention/detector/types.js";
import type { CastEvent, SessionEvent, SessionMeta } from "./format.js";

/** One stretch of the detector's verdict. Seconds since the session start. */
export type TimelineSpan = {
	t0: number;
	t1: number;
	state: AgentRunState;
	rule: string;
};

// screen: what Phingoo sees with no plugin installed.
// screen+hooks: a Phingoo terminal whose agent also has the hook plugin.
// hooks: a session started outside Phingoo (no pty to read, no exit event).
//
// The agent's own terminal state reports (OSC 7501, see
// services/attention/detector/terminal-state.ts) are bytes of the pty stream,
// so they belong to what "screen" can see: both screen modes feed them to the
// detector, through the same xterm OSC handler the app's pty mirror uses, at
// the time of the chunk that carried them. `terminalState: false` (bench:
// `--terminal-state off`) replays the rendered screen alone, to show what the
// reports add. The "hooks" mode has no pty and never sees them.
export type ReplayMode = "screen" | "screen+hooks" | "hooks";
export const REPLAY_MODES: readonly ReplayMode[] = [
	"screen",
	"screen+hooks",
	"hooks",
];

/** The app coalesces pty output into one screen read per this many ms. */
export const FRAME_MS = 50;

export type LoadedSession = {
	dir: string;
	meta: SessionMeta;
	cast: CastEvent[];
	events: SessionEvent[];
	/** Last instant of the recording, seconds. */
	endSec: number;
};

function parseJsonLines<T>(text: string): T[] {
	const out: T[] = [];
	for (const line of text.split("\n")) {
		if (line.trim() === "") continue;
		try {
			out.push(JSON.parse(line) as T);
		} catch {
			// A torn last line (hook killed mid-write) is skipped, not fatal.
		}
	}
	return out;
}

export function loadSession(dir: string): LoadedSession {
	const meta = JSON.parse(
		readFileSync(path.join(dir, "meta.json"), "utf8"),
	) as SessionMeta;
	const castLines = parseJsonLines<unknown>(
		readFileSync(path.join(dir, "session.cast"), "utf8"),
	);
	const cast = castLines.filter(
		(l): l is CastEvent => Array.isArray(l) && typeof l[0] === "number",
	);
	const eventsFile = path.join(dir, "events.jsonl");
	const events = existsSync(eventsFile)
		? parseJsonLines<SessionEvent>(readFileSync(eventsFile, "utf8")).filter(
				(e) => typeof e?.ts === "number",
			)
		: [];
	const lastCast = cast.length > 0 ? cast[cast.length - 1][0] : 0;
	return {
		dir,
		meta,
		cast,
		events,
		endSec: Math.max(meta.durationSec ?? 0, lastCast),
	};
}

export type HookNormalizer = (
	payload: unknown,
	at: number,
) => AgentSignal | null;
export type Normalizers = {
	hook: HookNormalizer | null;
	transcript: HookNormalizer | null;
};

const HOOKS_DIR = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"../../../services/attention/detector/hooks",
);

const BUILTIN_FILE = path.resolve(HOOKS_DIR, "../../hook-normalizers.ts");

function pascal(id: string): string {
	return id
		.split(/[^A-Za-z0-9]+/)
		.filter(Boolean)
		.map((p) => p[0].toUpperCase() + p.slice(1))
		.join("");
}

const normalizerCache = new Map<string, Promise<Normalizers>>();

/**
 * `services/attention/detector/hooks/<cli>.ts`, if it exists, exporting
 * `normalize<Cli>Hook` (and optionally `normalize<Cli>Transcript`); else the
 * app's built-in normalizer for that CLI from
 * `services/attention/hook-normalizers.ts`; else none.
 */
export function loadNormalizers(cli: string): Promise<Normalizers> {
	let cached = normalizerCache.get(cli);
	if (!cached) {
		cached = (async (): Promise<Normalizers> => {
			const none: Normalizers = { hook: null, transcript: null };
			if (!/^[a-z0-9][a-z0-9._-]*$/i.test(cli)) return none;
			const file = path.join(HOOKS_DIR, `${cli}.ts`);
			if (existsSync(file)) {
				const mod = (await import(pathToFileURL(file).href)) as Record<
					string,
					unknown
				>;
				const pick = (suffix: string): HookNormalizer | null => {
					const exact = mod[`normalize${pascal(cli)}${suffix}`];
					if (typeof exact === "function") return exact as HookNormalizer;
					const loose = Object.keys(mod).find(
						(k) => /^normalize/.test(k) && k.endsWith(suffix),
					);
					return loose && typeof mod[loose] === "function"
						? (mod[loose] as HookNormalizer)
						: null;
				};
				const hook = pick("Hook");
				if (hook) return { hook, transcript: pick("Transcript") };
			}
			// The app's built-in floor, used where no per-CLI file exists.
			if (existsSync(BUILTIN_FILE)) {
				const mod = (await import(pathToFileURL(BUILTIN_FILE).href)) as {
					BUILTIN_HOOK_NORMALIZERS?: Record<string, HookNormalizer>;
				};
				const hook = mod.BUILTIN_HOOK_NORMALIZERS?.[cli];
				if (typeof hook === "function") return { hook, transcript: null };
			}
			return none;
		})();
		normalizerCache.set(cli, cached);
	}
	return cached;
}

export type ReplayOptions = {
	mode: ReplayMode;
	/** Override the dynamically loaded normalizers (tests). */
	normalizers?: Normalizers;
	/** Capture the rendered screen at these times (seconds). */
	snapshotsAt?: readonly number[];
	/** Feed OSC 7501 state reports found in the pty stream. Default true. */
	terminalState?: boolean;
	/** Use this adapter instead of the registry's for `meta.cli` (tests). */
	adapter?: AgentAdapter;
};

export type ReplayResult = {
	timeline: TimelineSpan[];
	adapterId: string;
	/** Whether a hook normalizer for this CLI was found (hook modes). */
	hookNormalizer: boolean;
	signalsFed: number;
	/** OSC 7501 reports that became a signal (screen modes). */
	terminalStatesFed: number;
	framesFed: number;
	/** Screen lines per requested snapshot time. */
	snapshots: Map<number, string[]>;
};

type Step =
	| { at: number; order: number; kind: "o"; data: string }
	| { at: number; order: number; kind: "r"; cols: number; rows: number }
	| { at: number; order: number; kind: "signal"; signal: AgentSignal }
	| { at: number; order: number; kind: "exit"; exitCode: number | null }
	| { at: number; order: number; kind: "snap"; key: number };

/** Cast seconds -> virtual ms, rounded to the microsecond (float noise). */
const toMs = (sec: number) => Math.round(sec * 1e6) / 1e3;

type SyncCore = { _core?: { writeSync?: (data: string) => void } };

/**
 * Replay one recording on a virtual clock (ms since the session start) and
 * return what the detector would have shown, when it would have shown it.
 * A state begins at the virtual time the detector REPORTED it (after settle
 * times), not at the back-dated `since` of the verdict.
 */
export async function replaySession(
	session: LoadedSession,
	options: ReplayOptions,
): Promise<ReplayResult> {
	const { meta } = session;
	const useScreen = options.mode !== "hooks";
	const useHooks = options.mode !== "screen";
	const adapter = options.adapter ?? adapterById(meta.cli) ?? genericAdapter;
	const normalizers =
		options.normalizers ??
		(useHooks
			? await loadNormalizers(meta.cli)
			: { hook: null, transcript: null });
	const endMs = session.endSec * 1000;

	const steps: Step[] = [];
	let order = 0;
	if (useScreen) {
		for (const [t, kind, data] of session.cast) {
			if (kind === "o") {
				steps.push({ at: toMs(t), order: order++, kind: "o", data });
			} else if (kind === "r") {
				const m = /^(\d+)x(\d+)$/.exec(data);
				if (m) {
					steps.push({
						at: toMs(t),
						order: order++,
						kind: "r",
						cols: Number(m[1]),
						rows: Number(m[2]),
					});
				}
			}
		}
	}
	let signalsFed = 0;
	for (const event of session.events) {
		const at = event.ts - meta.startedAtMs;
		if (event.kind === "exit" && useScreen) {
			const code = (event.data as { exitCode?: unknown } | undefined)?.exitCode;
			steps.push({
				at,
				order: order++,
				kind: "exit",
				exitCode: typeof code === "number" ? code : null,
			});
		} else if (
			useHooks &&
			(event.kind === "hook" || event.kind === "transcript")
		) {
			// A `label` line written by a hook script is ground truth, not a
			// raw hook payload: the detector must never see it.
			if (event.name === "label") continue;
			const normalize =
				event.kind === "hook" ? normalizers.hook : normalizers.transcript;
			let signal: AgentSignal | null = null;
			try {
				signal = normalize?.(event.data, at) ?? null;
			} catch {
				// A normalizer that throws on a payload yields no signal, as in the app.
			}
			if (signal) {
				steps.push({
					at,
					order: order++,
					kind: "signal",
					signal: { ...signal, at },
				});
			}
		}
	}
	for (const t of options.snapshotsAt ?? []) {
		steps.push({ at: toMs(t), order: order++, kind: "snap", key: t });
	}
	steps.sort((a, b) => a.at - b.at || a.order - b.order);

	const term = useScreen
		? new Terminal({
				cols: meta.cols || 120,
				rows: meta.rows || 40,
				scrollback: 200,
				allowProposedApi: true,
				// Silences the one-line warning of the synchronous write below.
				logLevel: "off",
			})
		: null;
	let title: string | null = null;
	term?.onTitleChange((t) => {
		title = t;
	});
	// xterm's synchronous write is ~800x faster than awaiting the write
	// callback per frame (measured: 20,000 frames in 29 ms vs 22.8 s). It is
	// only unsafe with async parser hooks, and a bare headless terminal has
	// none. If a future xterm drops it, the awaited path takes over.
	const writeSync = (term as unknown as SyncCore | null)?._core?.writeSync;
	const write = async (data: string): Promise<void> => {
		if (!term) return;
		if (writeSync) {
			writeSync.call((term as unknown as SyncCore)._core, data);
			return;
		}
		await new Promise<void>((resolve) => term.write(data, resolve));
	};

	const detector = new AgentStateDetector(adapter, 0);
	const timeline: TimelineSpan[] = [];
	let open: TimelineSpan = { t0: 0, t1: 0, state: "unknown", rule: "none" };
	const observe = (at: number) => {
		const v = detector.current();
		if (v.state === open.state) return;
		const t = Math.max(open.t0, at / 1000);
		if (t > open.t0) timeline.push({ ...open, t1: t });
		open = { t0: t, t1: t, state: v.state, rule: v.rule };
	};

	// The agent's own state reports, read by the terminal's parser as the
	// bytes are written: the signal lands at the time of its chunk.
	let writingAt = 0;
	let terminalStatesFed = 0;
	const terminalState = new TerminalStateReader();
	if (term && options.terminalState !== false) {
		term.parser.registerOscHandler(TERMINAL_STATE_OSC, (payload) => {
			const signal = terminalState.push(payload, writingAt);
			if (signal) {
				detector.pushSignal(signal);
				terminalStatesFed++;
				observe(writingAt);
			}
			return false;
		});
	}

	let frameDueAt: number | null = null;
	let framesFed = 0;
	const snapshots = new Map<number, string[]>();
	const screenLines = (): string[] => {
		if (!term) return [];
		return [
			...frameFromBuffer(term.buffer.active, {
				cols: term.cols,
				rows: term.rows,
			}).lines,
		];
	};

	// Fire everything the clock alone causes up to (and including) `until`:
	// the coalesced frame read and the detector's settle deadlines.
	const advance = (until: number) => {
		for (;;) {
			const deadline = detector.nextDeadline();
			const frameAt =
				frameDueAt !== null && frameDueAt <= until ? frameDueAt : null;
			const deadlineAt =
				deadline !== null && deadline <= until ? deadline : null;
			if (frameAt === null && deadlineAt === null) return;
			if (deadlineAt !== null && (frameAt === null || deadlineAt < frameAt)) {
				detector.poll(deadlineAt);
				observe(deadlineAt);
				// A deadline that poll() did not clear would loop forever.
				if (detector.nextDeadline() === deadline) return;
				continue;
			}
			if (frameAt !== null && term) {
				const frame = frameFromBuffer(
					term.buffer.active,
					{ cols: term.cols, rows: term.rows },
					{ title },
				);
				detector.pushFrame(frame, frameAt);
				framesFed++;
				observe(frameAt);
			}
			frameDueAt = null;
		}
	};
	const scheduleFrame = (at: number) => {
		if (frameDueAt === null) {
			frameDueAt = (Math.floor(at / FRAME_MS) + 1) * FRAME_MS;
		}
	};

	try {
		for (const step of steps) {
			// A frame due exactly at `step.at` is read before the step applies.
			advance(step.at);
			switch (step.kind) {
				case "o":
					writingAt = step.at;
					await write(step.data);
					scheduleFrame(step.at);
					break;
				case "r":
					await write("");
					term?.resize(step.cols, step.rows);
					scheduleFrame(step.at);
					break;
				case "signal":
					detector.pushSignal(step.signal);
					signalsFed++;
					observe(step.at);
					break;
				case "exit":
					// The app reads the last output before it handles the exit.
					if (frameDueAt !== null) {
						await write("");
						frameDueAt = step.at;
						advance(step.at);
					}
					detector.pushExit(step.exitCode, step.at);
					observe(step.at);
					break;
				case "snap":
					await write("");
					snapshots.set(step.key, screenLines());
					break;
			}
		}
		advance(Math.max(endMs, 0));
	} finally {
		term?.dispose();
	}
	const endSec = Math.max(session.endSec, open.t0);
	timeline.push({ ...open, t1: endSec });
	return {
		timeline,
		adapterId: adapter.id,
		hookNormalizer: normalizers.hook !== null,
		signalsFed,
		terminalStatesFed,
		framesFed,
		snapshots,
	};
}
