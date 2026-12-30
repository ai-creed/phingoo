import type {
	AttentionProvider,
	ScreenFrame,
	ScreenReading,
} from "../types.js";
import { isEmptyPrompt, isShellsCursor } from "./codex.js";
import { ExitLines, type TerminalLines } from "./exit-lines.js";
import { readerFor } from "./index.js";
import { isAgents } from "./lines.js";

const PROVIDERS: readonly AttentionProvider[] = ["claude", "codex"];

/** What is known of the agents of one CLI that left a terminal. */
export type Departures = {
	rule: string;
	count(): number;
	/** Whether the last thing seen of any agent here is that one of these left. */
	isLast(): boolean;
	/** Whether the screen shows an exit line that nobody can place. */
	isDoubtful(): boolean;
};

/**
 * Whether one terminal holds an agent, of either CLI: from the first sign of one
 * until something newer says that it left. It has to see every screen that is read.
 */
export class AgentPresence {
	/** Told of by a registration, or drawn on the screen. */
	private agent: "told" | "drawn" | null = null;
	private lastLeft: AttentionProvider | null = null;
	private isDoubtful = false;
	private isDrawing = false;
	private readonly left = { claude: 0, codex: 0 };
	private readonly exits: ExitLines;

	constructor(
		lines: TerminalLines,
		private readonly onExit: () => void = () => {},
	) {
		this.exits = new ExitLines(lines);
	}

	get isThere(): boolean {
		return this.agent !== null;
	}

	/**
	 * Whether the last screen had an input box that a shell could have drawn too.
	 * Where an agent left, it is the shell's, or what the agent left there.
	 */
	get mayBeDrawing(): boolean {
		return this.isDrawing && this.lastLeft === null;
	}

	departuresOf(provider: AttentionProvider): Departures {
		return {
			rule: `${provider}.exited`,
			count: () => this.left[provider],
			isLast: () => this.lastLeft === provider,
			isDoubtful: () => this.isDoubtful,
		};
	}

	/** `frame` is the terminal's screen as it is now. */
	see(frame: ScreenFrame): void {
		const found = PROVIDERS.map((provider) => ({
			provider,
			reading: readerFor(provider).read(frame),
		}));
		const exits = found.flatMap(({ reading }) => reading.exit?.lines ?? []);
		this.exits.look(exits.map(({ first }) => first));
		const leaving = found.filter(({ reading }) => this.hasLeft(reading));

		const last = Math.max(-1, ...exits.map((exit) => exit.last));
		const lines = frame.lines.map((line, row) => (row <= last ? "" : line));
		const below = found.map(({ provider, reading: { exit, ...reading } }) => {
			if (last < 0) return { provider, reading };
			return exit?.lines.some((line) => line.last === last)
				? { provider, reading: exit.otherwise }
				: { provider, reading: readerFor(provider).read({ ...frame, lines }) };
		});
		const isSeen = below.some(
			({ provider, reading }) =>
				isAgents(reading) &&
				// A shell command can print Codex's dialogs just as they are.
				(provider === "claude" ||
					!isShellsCursor(frame) ||
					["idle", "working"].includes(reading.state)),
		);
		this.isDoubtful = exits.length > 0 && this.exits.isInDoubt && !isSeen;
		this.isDrawing =
			!isEmptyPrompt(frame) && below.some(({ reading }) => reading.shellLike);

		if (leaving.length > 0) {
			for (const { provider } of leaving) this.left[provider]++;
			this.agent = null;
			this.lastLeft = leaving[0].provider;
			this.exits.vouch();
			this.onExit();
		}
		if (isSeen) this.noteSeen();
	}

	/** An agent was believed to be there by the terminal's tracker. */
	noteSeen(): void {
		this.agent = "drawn";
		this.lastLeft = null;
		this.exits.vouch();
	}

	/** A line that starts an agent was sent to the shell. */
	noteLaunch(): void {
		this.agent = null;
		this.lastLeft = null;
		this.exits.vouch();
	}

	/**
	 * To be called as an agent registers, and the result once that counts. An exit
	 * line printed in between is not older than the agent.
	 */
	registering(): () => void {
		const vouch = this.exits.vouching();
		return () => {
			this.agent ??= "told";
			this.lastLeft = null;
			vouch();
		};
	}

	/** The app says that no agent is there. */
	noteNone(): void {
		this.agent = null;
	}

	drop(): void {
		this.exits.drop();
	}

	private hasLeft({ state, exit }: ScreenReading): boolean {
		if (!this.exits.vouched) return state === "exited";
		// Its input box is dead: no line says so, only what stands below.
		if (this.agent === "drawn") {
			if ((exit?.otherwise.state ?? state) === "exited") return true;
		}
		const last = exit?.lines[exit.lines.length - 1];
		return last !== undefined && this.exits.isOld(last.first) === false;
	}
}
