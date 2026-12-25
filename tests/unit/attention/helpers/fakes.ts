import type {
	AttentionAdapterSource,
	AttentionMirror,
	AttentionTimerHandle,
} from "../../../../services/attention/attention-detector-service";
import {
	genericAdapter,
	type AgentAdapter,
} from "../../../../services/attention/detector";

// Stand-in adapters. Tests of the service, coordinator, hook host and bench
// mechanics must not depend on any one CLI's screen rules (those have their
// own tests on real recorded screens under tests/unit/attention/adapters/),
// so these read the first word of the screen: SPIN -> working, IDLE -> done,
// ASK <question> -> waiting, anything else -> unknown. They carry real CLI
// ids because hooks, cwd routing and labels key on the id.
export function fakeAdapter(
	id: string,
	over: Partial<AgentAdapter> = {},
): AgentAdapter {
	return {
		id,
		label: `Fake ${id}`,
		binaries: [id],
		titlePattern: new RegExp(`\\b${id}\\b`, "i"),
		settle: { working: 0, waiting: 250, done: 900, failed: 500 },
		readScreen(frame) {
			const line = frame.lines.find((l) => l !== "") ?? "";
			const [word, ...rest] = line.split(" ");
			if (word === "SPIN")
				return { state: "working", rule: "fake.spin", detail: null };
			if (word === "IDLE")
				return { state: "done", rule: "fake.idle", detail: null };
			if (word === "ASK")
				return {
					state: "waiting",
					rule: "fake.ask",
					detail: rest.join(" ") || null,
				};
			return { state: "unknown", rule: "none", detail: null };
		},
		...over,
	};
}

/** An adapter source over stand-ins, resolving like the real registry. */
export function fakeAdapters(
	adapters: readonly AgentAdapter[] = [
		fakeAdapter("claude"),
		fakeAdapter("codex"),
	],
): AttentionAdapterSource {
	return {
		resolve(command, title) {
			const bin = command?.trim().split(/\s+/)[0]?.split(/[/\\]/).pop();
			return (
				adapters.find((a) => bin && a.binaries.includes(bin)) ??
				adapters.find((a) => title && a.titlePattern?.test(title)) ??
				genericAdapter
			);
		},
		byId: (id) => adapters.find((a) => a.id === id) ?? null,
	};
}

export const SPINNER = "SPIN";
export const IDLE = "IDLE";
export const PERMISSION = "ASK Do you want to proceed?";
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
