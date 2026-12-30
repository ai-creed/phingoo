// Which conversation each terminal holds, after every order of events, against a
// model written from the rules alone. The terminals are plain lists of lines, so a
// case costs little; real ones are in the other tests.
import { describe, expect, it } from "vitest";
import { virtualClock } from "../../../../scripts/attention-eval/lib/virtual-clock.js";
import type { ShadowMirror } from "../../../../services/attention/shadow/shadow-agent.js";
import { AttentionShadowService } from "../../../../services/attention/shadow/shadow-service.js";
import type {
	AttentionProvider,
	ScreenFrame,
} from "../../../../services/attention/types.js";
import { IDLE, PICKER } from "../tracker-harness.js";

type Cli = AttentionProvider;
type Published = Cli | "cursor" | "none";
export type Event =
	| [kind: "idle" | "menu" | "exit" | "send" | "resume" | "start", cli: Cli]
	| [kind: "publish", as: Published]
	| [kind: "blank" | "accept" | "restart"];

const CLIS = ["claude", "codex"] as const;
export const EVENTS: readonly Event[] = [
	...CLIS.flatMap((cli): Event[] => [
		["idle", cli],
		["menu", cli],
		["exit", cli],
		["send", cli],
		["resume", cli],
		["start", cli],
		["publish", cli],
	]),
	["publish", "cursor"],
	["publish", "none"],
	["blank"],
	["accept"],
	["restart"],
];

const uuid = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const resume = (cli: Cli, n: number) =>
	cli === "claude" ? `claude --resume ${uuid(n)}` : `codex resume ${uuid(n)}`;
const lastWords = (cli: Cli) =>
	cli === "claude"
		? resume(cli, 0)
		: `To continue this session, run ${resume(cli, 0)}`;

/** What the rules say of one terminal. */
class Model {
	isThere = false;
	name: { id: number; cli: Cli; by: "line" | "registration" } | null = null;
	private published: Published | null = null;
	/** The last agent seen here left, and its last words are on the screen. */
	private left: Cli | null = null;
	/** An agent's own screen is up. */
	private isShown = false;
	/** The tracked CLI's agent is known to have left. */
	private isTrackedGone = false;
	private newest: number;
	private refuted = { claude: 0, codex: 0 };
	private sent: { id: number; cli: Cli }[] = [];

	constructor(now: number) {
		this.newest = now;
	}

	private look(): void {
		if (!this.isShown) return;
		this.isThere = true;
		this.left = null;
	}

	on([kind, whose]: Event, now: number): void {
		const cli = whose as Cli;
		const tracked = this.published;
		if (kind === "idle" || kind === "menu") {
			this.isShown = true;
			this.look();
			if (kind === "idle" && tracked === cli) this.isTrackedGone = false;
		} else if (kind === "blank") {
			this.isShown = false;
			this.left = null;
		} else if (kind === "exit") {
			this.isShown = this.isThere = false;
			this.left = cli;
			this.name = null;
			this.newest = now;
			if (tracked === cli) this.isTrackedGone = true;
		} else if (kind === "send") {
			this.look();
			this.sent.push({ id: now, cli });
		} else if (kind === "accept") {
			const sent = this.sent.shift();
			if (!sent) return;
			const isOthers =
				(tracked === "claude" || tracked === "codex") &&
				tracked !== sent.cli &&
				!this.isTrackedGone;
			if (isOthers || sent.id < Math.max(this.newest, this.refuted[sent.cli])) {
				return;
			}
			this.isThere = true;
			this.left = null;
			this.newest = sent.id;
			this.name = { ...sent, by: "registration" };
		} else if (kind === "resume" || kind === "start") {
			this.look();
			if (this.isThere) return;
			this.left = null;
			this.newest = now;
			this.name = kind === "resume" ? { id: now, cli, by: "line" } : null;
		} else if (kind === "publish" && whose !== tracked) {
			for (const other of CLIS) if (other !== whose) this.refuted[other] = now;
			const wasTaken = this.name?.cli === tracked;
			const isStarting = whose === "none" && this.name?.by === "line";
			if (wasTaken || (this.name?.cli !== whose && !isStarting)) {
				this.name = null;
			}
			if (whose === "none") this.isThere = false;
			this.published = whose as Published;
			this.isTrackedGone = this.left === whose;
			if (whose === "claude" || whose === "codex") this.look();
		}
	}
}

const ROWS = 60;

/** A terminal that only ever prints at its end. */
class Printed {
	private lines: string[] = [];
	private cursor = { row: 0, col: 0 };
	private isPlaced = true;

	print(text: readonly string[], at?: ScreenFrame): void {
		const from = this.lines.length;
		this.lines.push(...text);
		const last = this.lines.length - 1;
		this.isPlaced = !at || at.cursorRow > 0 || at.cursorCol > 0;
		this.cursor = at
			? { row: from + at.cursorRow, col: at.cursorCol }
			: { row: last, col: this.lines[last].length };
	}

	clear(): void {
		this.lines.push(...Array.from({ length: ROWS }, () => ""));
	}

	mirror(): ShadowMirror {
		const top = () => Math.max(0, this.lines.length - ROWS);
		const { lines } = this;
		const placed = () =>
			this.isPlaced
				? { x: this.cursor.col, y: this.cursor.row - top() }
				: { x: 0, y: 0 };
		return {
			cols: 200,
			rows: ROWS,
			altScreen: false,
			title: null,
			drained: () => Promise.resolve(),
			buffer: {
				get baseY() {
					return top();
				},
				get cursorX() {
					return placed().x;
				},
				get cursorY() {
					return placed().y;
				},
				getLine: (i: number) => ({
					translateToString: () => (lines[i] ?? "").trimEnd(),
				}),
			} as unknown as ShadowMirror["buffer"],
			markRow: (row) => {
				const place = top() + row;
				return place < 0 ? null : { row: () => place - top(), drop: () => {} };
			},
		};
	}
}

const textOf = ({ lines }: ScreenFrame) =>
	lines.join("\n").trimEnd().split("\n");
const SCREENS = { idle: IDLE, menu: PICKER };

/** Plays `events`, each in terminal 0 or 1; the first difference from the model. */
export async function play(
	events: readonly (readonly [terminal: number, event: Event])[],
): Promise<string | null> {
	const clock = virtualClock(0);
	const printed = [new Printed(), new Printed()];
	let count = 0;
	const idOf = (i: number) => `term-${i}`;
	const service = new AttentionShadowService({
		store: { append: () => {}, stop: () => {} },
		home: "/nowhere",
		clock,
		random: () => 0.5,
	});
	service.attachTerminals({
		getMirror: (id) => printed[Number(id.slice(5))].mirror(),
		listSessions: () =>
			printed.map((_, i) => ({
				id: idOf(i),
				workspaceId: "ws",
				worktreeId: "wt",
				status: "running",
			})),
	});
	const { bindings } = (
		service as unknown as {
			context: { bindings: { claimants(ref: object): string[] } };
		}
	).context;
	const models = printed.map(() => new Model(count));
	for (const i of printed.keys()) service.noteTerminalCreated(idOf(i));
	const sent: (() => void)[][] = printed.map(() => []);
	const names: { id: number; cli: Cli }[] = [];

	for (const [t, event] of events) {
		const [kind, whose] = event;
		const cli = whose as Cli;
		const id = idOf(t);
		const now = ++count;
		const type = (line: string) => service.noteInput(id, `${line}\r`);
		if (kind === "idle" || kind === "menu") {
			const frame = SCREENS[kind][cli];
			printed[t].print(textOf(frame), frame);
			service.noteActivity(id);
		} else if (kind === "exit") {
			printed[t].print([lastWords(cli), "$ "]);
			service.noteActivity(id);
		} else if (kind === "blank") {
			printed[t].clear();
			printed[t].print(["  a table"]);
			service.noteActivity(id);
		} else if (kind === "send") {
			names.push({ id: now, cli });
			sent[t].push(
				service.registrationSent({
					worktreeId: "wt",
					terminalSessionId: id,
					provider: cli,
					resumeCommand: resume(cli, now),
				}),
			);
		} else if (kind === "accept") {
			sent[t].shift()?.();
		} else if (kind === "resume") {
			names.push({ id: now, cli });
			type(resume(cli, now));
		} else if (kind === "start") {
			type(cli);
		} else if (kind === "publish") {
			service.noteAgent({
				worktreeId: "wt",
				terminalSessionId: id,
				provider: whose === "none" ? null : (whose as string),
				agentDetected: whose !== "none",
			});
		} else {
			service.noteTerminalExit(id);
			printed[t] = new Printed();
			service.noteTerminalCreated(id);
			models[t] = new Model(now);
			sent[t] = [];
		}
		models[t].on(event, now);

		await new Promise((resolve) => setImmediate(resolve));
		clock.advanceTo(clock.now() + 600);
		await new Promise((resolve) => setImmediate(resolve));

		for (const [i, { name }] of models.entries()) {
			const held = names.filter((one) =>
				bindings
					.claimants({ provider: one.cli, conversationId: uuid(one.id) })
					.includes(idOf(i)),
			);
			const got = held.map((one) => one.id).join();
			const want = name ? String(name.id) : "";
			if (got !== want) {
				service.dispose();
				return `event ${now} (${event.join(" ")}): terminal ${i} holds "${got}", not "${want}"`;
			}
		}
	}
	const pending = clock.pendingTimers();
	service.dispose();
	if (clock.pendingTimers() > 0) return "a timer is left";
	return pending > 2 ? "timers pile up" : null;
}

const told = (events: readonly (readonly [number, Event])[]) =>
	events.map(([t, event]) => `${t}: ${event.join(" ")}`).join(", ");

describe("whose a conversation is, event by event", () => {
	it("Codex's exit under the box of a Claude that is gone", async () => {
		const events: Event[] = [
			["idle", "claude"],
			["exit", "codex"],
			["resume", "claude"],
			["publish", "claude"],
		];
		expect(await play(events.map((event) => [0, event]))).toBeNull();
	});

	const PAIRS = EVENTS.flatMap((a) => EVENTS.map((b) => [a, b] as const));

	it.each(PAIRS.map(([a, b]) => [a.join(" "), b.join(" "), a, b] as const))(
		"%s, %s, then anything",
		async (_a, _b, a, b) => {
			for (const c of EVENTS) {
				const events = [a, b, c].map((event) => [0, event] as const);
				expect(await play(events), told(events)).toBeNull();
			}
		},
	);

	it.each(Array.from({ length: 40 }, (_, i) => i))(
		"longer orders over two terminals, seed %i",
		async (seed) => {
			let state = seed + 1;
			const below = (n: number) => {
				state = (state + 0x6d2b79f5) | 0;
				let x = Math.imul(state ^ (state >>> 15), 1 | state);
				x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
				return ((x ^ (x >>> 14)) >>> 0) % n;
			};
			for (let i = 0; i < 10; i++) {
				const events = Array.from(
					{ length: 4 + below(5) },
					() => [below(2), EVENTS[below(EVENTS.length)]] as const,
				);
				expect(await play(events), told(events)).toBeNull();
			}
		},
	);
});
