import { Terminal } from "@xterm/headless";

import { CandidateTracker } from "../../../services/attention/candidate-tracker.js";
import {
	frameFromMirror,
	linesOfMirror,
} from "../../../services/attention/screen/frame.js";
import { readerFor } from "../../../services/attention/screen/index.js";
import { AgentPresence } from "../../../services/attention/screen/presence.js";
import type { AttentionVerdict } from "../../../services/attention/types.js";
import { markRow } from "../../../services/pty-inspect/pty-mirror.js";
import { TERMINAL_SCROLLBACK_ROWS } from "../../../shared/constants/terminal-geometry.js";
import type { RecordedSession } from "./corpus.js";
import type { Capability } from "./score.js";
import { virtualClock } from "./virtual-clock.js";

/** One change of what a detector says about a recorded session. */
export type PredictedEntry = {
	sessionId: string;
	turn: number | null;
	capability: Capability | "waiting" | "turn-end" | "unknown";
	/** When it was said, in ms since the start of the recording. */
	atMs: number | null;
	caseId?: string;
	rule: string;
};

export function capabilityOf({
	state,
	rule,
}: AttentionVerdict): PredictedEntry["capability"] {
	if (rule === "turn-end.unverified") return "turn-end";
	// A terminal that has not started a turn claims nothing that can be scored.
	return state === "idle" ? "unknown" : state;
}

type Step = { at: number } & (
	| { kind: "o"; data: string }
	| { kind: "r"; cols: number; rows: number }
	| { kind: "exit" }
);

function stepsOf(s: RecordedSession): Step[] {
	const steps: Step[] = [];
	for (const [seconds, code, data] of s.cast) {
		// Rounded to the microsecond, or float noise moves a sample past a tie.
		const at = Math.round(seconds * 1e6) / 1e3;
		if (code === "o") steps.push({ at, kind: "o", data });
		if (code === "r") {
			const [cols, rows] = data.split("x").map(Number);
			steps.push({ at, kind: "r", cols, rows });
		}
	}
	for (const event of s.events) {
		if (event.kind === "exit") {
			steps.push({ at: event.ts - s.startedAtMs, kind: "exit" });
		}
	}
	return steps.sort((a, b) => a.at - b.at);
}

const NO_TRANSCRIPT = "no-transcript";

type SyncCore = { writeSync?: (data: string) => void };

/**
 * Feeds one recording to the live tracker at its recorded times, on a clock
 * that jumps from one to the next.
 */
export async function replaySession(
	s: RecordedSession,
): Promise<PredictedEntry[]> {
	const term = new Terminal({
		cols: s.cols,
		rows: s.rows,
		scrollback: TERMINAL_SCROLLBACK_ROWS,
		allowProposedApi: true,
		// Silences the one-line warning of the synchronous write below.
		logLevel: "off",
	});
	let title: string | null = null;
	term.onTitleChange((next) => {
		title = next;
	});
	const mirror = {
		get cols() {
			return term.cols;
		},
		get rows() {
			return term.rows;
		},
		get buffer() {
			return term.buffer.active;
		},
		get altScreen() {
			return term.buffer.active.type === "alternate";
		},
		get title() {
			return title;
		},
		markRow: (row: number) => markRow(term, row),
	};
	// Awaiting the write callback per chunk is about 800 times slower. The
	// synchronous write is internal to xterm, hence the awaited path beside it.
	const core = (term as unknown as { _core?: SyncCore })._core;
	const write = core?.writeSync
		? (data: string) => core.writeSync?.(data)
		: (data: string) =>
				new Promise<void>((resolve) => term.write(data, resolve));

	const clock = virtualClock();
	const entries: PredictedEntry[] = [];
	let replyDue = false;
	const presence = new AgentPresence(linesOfMirror(() => mirror));
	const tracker = new CandidateTracker({
		reader: readerFor(s.provider),
		readFrame: () => {
			const frame = frameFromMirror(mirror);
			presence.see(frame);
			return frame;
		},
		departures: presence.departuresOf(s.provider),
		clock,
		startedAt: 0,
		readReply: async () => {
			replyDue = true;
			return { kind: "unusable", reason: NO_TRANSCRIPT };
		},
		onVerdict: (v) => {
			// Recordings come with no transcript, so this verdict only says that,
			// and it would end the turn-end claim before it.
			// A clock jump can also reach the read's time limit before the answer.
			if (
				v.rule === `reply.${NO_TRANSCRIPT}` ||
				v.rule === "reply.read-timeout"
			) {
				return;
			}
			entries.push({
				sessionId: s.id,
				turn: v.turn,
				capability: capabilityOf(v),
				atMs: v.emittedAt,
				rule: v.rule,
			});
		},
	});
	try {
		for (const step of stepsOf(s)) {
			clock.advanceTo(step.at);
			// The reply is checked against the screen, so it has to be answered
			// before the next output changes that.
			if (replyDue) {
				replyDue = false;
				await new Promise((resolve) => setImmediate(resolve));
			}
			if (step.kind === "o") {
				await write(step.data);
				tracker.noteOutput();
			} else if (step.kind === "r") {
				term.resize(step.cols, step.rows);
				tracker.noteResize();
			} else {
				tracker.noteExit();
			}
		}
		clock.advanceTo(s.endMs);
	} finally {
		tracker.dispose();
		term.dispose();
	}
	return entries;
}
