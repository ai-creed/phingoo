import type {
	AttentionMirror,
	AttentionTimerHandle,
} from "../../../../services/attention/attention-detector-service";

// Screens as Claude Code 2.x draws them (same shapes as detector.test.ts).
export const SPINNER =
	"⏺ Bash(node a.js)\n\n✻ Cooking… (12s · ↓ 1.2k tokens · esc to interrupt)\n\n────────────────────\n❯ \n────────────────────\n  ? for shortcuts";
export const IDLE =
	"⏺ The output is 1.\n\n────────────────────\n❯ \n────────────────────\n  ? for shortcuts";
export const PERMISSION = [
	"⏺ Bash(rm -rf build)",
	"  ⎿  Running…",
	"",
	"────────────────────────────────────────",
	" Bash command",
	"",
	"   rm -rf build",
	"   Remove the build directory",
	"",
	" Do you want to proceed?",
	" ❯ 1. Yes",
	"   2. Yes, and don't ask again for rm commands in /tmp/repo",
	"   3. No, and tell Claude what to do differently (esc)",
].join("\n");
export const SHELL_PROMPT = "user@host repo % ";

/** A mirror whose screen is whatever text was last set. */
export class FakeMirror implements AttentionMirror {
	cols = 80;
	rows = 24;
	altScreen = false;
	reads = 0;
	private lines: string[] = [];

	constructor(text = "") {
		this.setScreen(text);
	}

	setScreen(text: string): void {
		this.lines = text.split("\n");
	}

	get buffer() {
		this.reads++;
		const lines = this.lines;
		return {
			baseY: 0,
			cursorX: 0,
			cursorY: Math.max(0, lines.length - 1),
			type: "normal",
			getLine: (y: number) => ({
				translateToString: () => lines[y] ?? "",
			}),
		};
	}
}

/** Manual clock + timer queue; `advance` fires due timers in time order. */
export class FakeClock {
	time = 1_000_000;
	private seq = 0;
	private timers = new Map<number, { at: number; fn: () => void }>();

	now = (): number => this.time;

	setTimer = (fn: () => void, delayMs: number): AttentionTimerHandle => {
		const id = ++this.seq;
		this.timers.set(id, { at: this.time + Math.max(0, delayMs), fn });
		return id;
	};

	clearTimer = (handle: AttentionTimerHandle): void => {
		this.timers.delete(handle as number);
	};

	get pending(): number {
		return this.timers.size;
	}

	advance(ms: number): void {
		const end = this.time + ms;
		for (;;) {
			let nextId: number | null = null;
			let nextAt = Number.POSITIVE_INFINITY;
			for (const [id, t] of this.timers) {
				if (t.at <= end && t.at < nextAt) {
					nextId = id;
					nextAt = t.at;
				}
			}
			if (nextId === null) break;
			const timer = this.timers.get(nextId)!;
			this.timers.delete(nextId);
			this.time = Math.max(this.time, timer.at);
			timer.fn();
		}
		this.time = end;
	}
}
