// One tracker on a virtual clock, shown recorded screens.
import { virtualClock } from "../../../scripts/attention-eval/lib/virtual-clock.js";
import {
	CandidateTracker,
	type SampleInfo,
	type TurnWindow,
} from "../../../services/attention/candidate-tracker.js";
import { readerFor } from "../../../services/attention/screen/index.js";
import type { ReplyEvidence } from "../../../services/attention/transcript/select-reply.js";
import type {
	AttentionProvider,
	AttentionVerdict,
	ScreenFrame,
} from "../../../services/attention/types.js";
import { loadIndex, loadScreen } from "./screen/load-screen.js";

export type ReplyRead = {
	window: TurnWindow;
	mayRead: () => boolean;
	at: number;
	resolve: (reply: ReplyEvidence) => void;
	reject: (error: Error) => void;
};

function screen(provider: AttentionProvider, name: string): ScreenFrame {
	const fixture = loadIndex(provider).find((f) => f.name === name);
	if (!fixture) throw new Error(`no fixture ${name}`);
	return loadScreen(provider, fixture);
}

/** Codex's screens were kept without the cursor, which is in its composer. */
function inComposer(frame: ScreenFrame): ScreenFrame {
	const row = frame.lines.map((l) => l.startsWith("›")).lastIndexOf(true);
	return { ...frame, cursorRow: row, cursorCol: 2 };
}

export const PROVIDERS = ["claude", "codex"] as const;

export const WORKING = {
	claude: screen("claude", "2-1-352-working-hook-userpromptsubmit"),
	codex: screen("codex", "working-0.160.0"),
};
export const APPROVAL = {
	claude: screen("claude", "2-1-352-waiting-hook-permissionrequest-bash"),
	codex: screen("codex", "approval-command-0.172.0"),
};
export const IDLE = {
	claude: screen("claude", "2-1-352-done-hook-stop"),
	codex: inComposer(screen("codex", "idle-composer-0.172.0")),
};
export const CANCELLED = {
	claude: screen("claude", "2-1-352-done-driver-pressed-esc-on-dialog"),
	codex: screen("codex", "idle-after-interrupt-0.160.0"),
};
export const PICKER = {
	claude: screen("claude", "2-1-352-user-menu-model"),
	codex: screen("codex", "user-menu-model-0.150.0"),
};
export const FAILED = {
	claude: screen("claude", "2-1-301-failed-hook-stopfailure"),
	codex: screen("codex", "error-0.172.0"),
};
export const EXITED = {
	claude: screen("claude", "2-1-352-exited"),
	codex: screen("codex", "exited-0.172.0"),
};
/** What an agent asks before its first prompt. */
export const TRUST = {
	claude: screen("claude", "2-1-352-waiting-driver-forced-dialog-trust"),
	codex: screen("codex", "trust-dialog-0.150.0"),
};
/** A dialog that names neither a picker nor a request. */
export const UNNAMED_DIALOG = screen(
	"claude",
	"2-1-118-waiting-driver-forced-dialog-auto-mode",
);
export const BLANK: ScreenFrame = { ...IDLE.claude, lines: [], title: null };

/** `next` drawn under what `before` left on the screen. */
export function below(before: ScreenFrame, next: ScreenFrame): ScreenFrame {
	const kept = before.lines.join("\n").trimEnd().split("\n");
	const lines = [...kept, ...next.lines];
	return {
		...next,
		lines,
		rows: lines.length,
		cursorRow: kept.length + next.cursorRow,
	};
}

export function harness(
	provider: AttentionProvider,
	startedAt: number = 0,
	generation?: number,
) {
	const clock = virtualClock(startedAt);
	const verdicts: AttentionVerdict[] = [];
	const samples: SampleInfo[] = [];
	let frame: ScreenFrame | null = BLANK;
	const hooks: {
		onSample?: () => void;
		onVerdict?: (v: AttentionVerdict) => void;
		onRead?: (read: ReplyRead) => void;
		onReadFrame?: () => void;
		onJudge?: () => void;
	} = {};
	/** Every reply read so far, each waiting for the test to answer it. */
	const reads: ReplyRead[] = [];
	const reader = readerFor(provider);
	const tracker = new CandidateTracker({
		reader: {
			...reader,
			read: (f) => {
				hooks.onJudge?.();
				return reader.read(f);
			},
		},
		readFrame: () => {
			hooks.onReadFrame?.();
			return frame;
		},
		clock,
		startedAt,
		generation,
		readReply: (window, mayRead) =>
			new Promise((resolve, reject) => {
				reads.push({ window, mayRead, at: clock.now(), resolve, reject });
				hooks.onRead?.(reads[reads.length - 1]);
			}),
		onVerdict: (v) => {
			verdicts.push(v);
			hooks.onVerdict?.(v);
		},
		onSample: (s) => {
			samples.push(s);
			hooks.onSample?.();
		},
	});
	const show = (next: ScreenFrame | null) => {
		frame = next;
	};
	/** Paints `next`, announces it and lets it settle. */
	const paint = (next: ScreenFrame) => {
		show(next);
		tracker.noteOutput();
		clock.advanceTo(clock.now() + 1_000);
		return tracker.current();
	};
	const readTimes = () => samples.map((s) => s.at);
	return {
		clock,
		tracker,
		verdicts,
		samples,
		hooks,
		show,
		paint,
		readTimes,
		reads,
	};
}
