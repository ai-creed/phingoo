import {
	type AttentionClock,
	SAMPLE_INTERVAL_MS,
} from "../candidate-tracker.js";
import { ConversationBindings } from "../conversation/bindings.js";
import {
	type ConversationRef,
	parseResumeForm,
} from "../conversation/resume-form.js";
import { frameFromMirror, linesOfMirror } from "../screen/frame.js";
import { AgentPresence } from "../screen/presence.js";
import type { AttentionProvider, ScreenFrame } from "../types.js";
import type {
	CaptureRecord,
	CaptureStore,
	ReportAttribution,
} from "./capture-store.js";
import {
	ShadowAgent,
	type ShadowContext,
	type ShadowMirror,
} from "./shadow-agent.js";

/** The fields of a `TerminalSession` that are read. */
type ListedTerminal = {
	id: string;
	workspaceId: string;
	worktreeId: string;
	status: string;
};

export type TerminalSource = {
	getMirror(id: string): ShadowMirror | undefined;
	listSessions(): readonly ListedTerminal[];
};

export type AgentNotice = {
	worktreeId: string;
	terminalSessionId: string | null;
	provider: string | null;
	agentDetected: boolean;
};

export type RegistrationNotice = {
	worktreeId: string;
	terminalSessionId: string;
	/** Free text from the agent, by convention the name of its program. */
	provider: string;
	resumeCommand: string;
};

/** What is read of an `AttentionLogEvent`. */
export type ReportedEvent =
	| { type: "mcp"; ts: number; worktreeId: string; state: string }
	| {
			type: "resolution";
			ts: number;
			worktreeId: string;
			after: { state: string; source: string } | null;
	  }
	| { type: "classifier" | "lifecycle" | "mcp_resume_rejected" };

type Terminal = {
	createdAt: number;
	/** When a line that starts an agent was last sent to its shell. */
	launchedAt: number | null;
	/**
	 * The last creation, exit, launch or registration. Each says anew which
	 * conversation the terminal holds. Numbered as the service hears of them, since
	 * several can fall into one millisecond.
	 */
	newest: number;
	/** The last publication that said of each CLI that its agent is not here. */
	refuted: Record<AttentionProvider, number>;
	published: AgentNotice | null;
	agent: ShadowAgent | null;
	hadAgent: boolean;
	presence: AgentPresence;
	/** When the last agent left, if it had when it was replaced. */
	replacedLeftAt: number | null;
	/** Counted on over the terminal's trackers, so no two turns share a name. */
	generation: number;
	/** A conversation named, and claimed, before its agent was published. */
	waiting: { ref: ConversationRef; by: "line" | "registration" } | null;
	/** The timer of the next look at a terminal that has no tracker. */
	look: { handle: unknown } | null;
};

const PROVIDERS: readonly AttentionProvider[] = ["claude", "codex"];
const ONE_LINE = /^([^\r\n]*)(?:\r\n|\r|\n)$/;

function trackedProvider(notice: AgentNotice): AttentionProvider | null {
	const { agentDetected, provider } = notice;
	return agentDetected && (provider === "claude" || provider === "codex")
		? provider
		: null;
}

/** The app publishes again whenever a terminal's label changes. */
function saysTheSame(a: AgentNotice | null, b: AgentNotice): boolean {
	return (
		a !== null &&
		a.agentDetected === b.agentDetected &&
		(!b.agentDetected || a.provider === b.provider)
	);
}

/**
 * Watches the app's terminals and writes down what a candidate detector would
 * have said, next to what the agents report and what the app shows. It only
 * reads the terminals, and nothing it concludes reaches the app.
 */
export class AttentionShadowService {
	private readonly store: Pick<CaptureStore, "append" | "stop"> &
		Partial<Pick<CaptureStore, "flush">>;
	private readonly context: ShadowContext;
	private readonly terminals = new Map<string, Terminal>();
	/** The time of each worktree's last report of each state. */
	private readonly lastReports = new Map<string, number>();
	private source: TerminalSource | null = null;
	/** How many events there were that can say whose a conversation is. */
	private events = 0;
	private disposed = false;

	constructor(d: {
		store: AttentionShadowService["store"];
		home: string;
		clock?: AttentionClock;
		random?: () => number;
	}) {
		this.store = d.store;
		const clock = d.clock ?? {
			now: Date.now,
			setTimer: (fn, delayMs) => setTimeout(fn, delayMs),
			clearTimer: (handle) => clearTimeout(handle as NodeJS.Timeout),
		};
		this.context = {
			home: d.home,
			clock,
			random: d.random ?? Math.random,
			bindings: new ConversationBindings(() => clock.now()),
			usedCalls: new Set(),
			mirrorOf: (id) => this.mirrorOf(id),
			append: (record) => this.append(record),
		};
	}

	attachTerminals(s: TerminalSource): void {
		this.source = s;
	}

	noteTerminalCreated(id: string): void {
		this.safely(() => {
			this.terminal(id);
		});
	}

	noteActivity(id: string): void {
		this.safely(() => {
			const terminal = this.terminals.get(id);
			if (terminal?.agent) terminal.agent.noteOutput();
			else if (terminal) this.lookSoon(id, terminal);
		});
	}

	noteTerminalExit(id: string): void {
		this.safely(() => {
			const terminal = this.terminals.get(id);
			if (!terminal) return;
			terminal.agent?.end();
			this.dropWaiting(id, terminal);
			this.forget(terminal);
			this.terminals.delete(id);
		});
	}

	noteAgent(n: AgentNotice): void {
		this.safely(() => {
			const id = n.terminalSessionId;
			if (id === null) return;
			const listed = this.running(id);
			if (listed?.worktreeId !== n.worktreeId) return;
			const terminal = this.terminal(id);
			if (saysTheSame(terminal.published, n)) return;
			terminal.published = { ...n };
			const provider = trackedProvider(n);
			const number = ++this.events;
			for (const other of PROVIDERS) {
				if (other !== provider) terminal.refuted[other] = number;
			}
			const { agent, waiting } = terminal;
			if (agent) {
				terminal.replacedLeftAt = agent.leftAt;
				terminal.generation = agent.close() + 1;
				terminal.agent = null;
			}
			if (!n.agentDetected) terminal.presence.noteNone();
			// The app calls every shell one without an agent until it knows better.
			const isStarting = !n.agentDetected && waiting?.by === "line";
			if (waiting && waiting.ref.provider !== provider && !isStarting) {
				this.dropWaiting(id, terminal);
			}
			if (provider) this.track(terminal, listed, provider);
		});
	}

	noteInput(id: string, data: string): void {
		this.safely(() => {
			const line = ONE_LINE.exec(data)?.[1];
			const program = line && /^\s*(\S+)/.exec(line)?.[1];
			if (program !== "claude" && program !== "codex") return;
			const listed = this.running(id);
			if (!listed) return;
			const terminal = this.terminal(id);
			const { presence } = terminal;
			this.look(id, terminal);
			// Typed to an agent, it is a message and not a command.
			if (presence.isThere || presence.mayBeDrawing) return;
			const now = this.context.clock.now();
			presence.noteLaunch();
			terminal.launchedAt = now;
			terminal.newest = ++this.events;
			if (terminal.agent?.provider === program) terminal.agent.noteLaunch(now);
			const ref = parseResumeForm(line as string);
			if (ref) {
				this.offer(terminal, listed, { ref, by: "line" });
			} else {
				this.dropWaiting(id, terminal);
				terminal.agent?.unclaim();
			}
		});
	}

	/** Told as one is sent. It counts once the result is called: the app took it. */
	registrationSent(n: RegistrationNotice): () => void {
		const id = n.terminalSessionId;
		let isThere = () => {};
		this.safely(() => {
			const terminal = this.terminals.get(id);
			if (!terminal) return;
			// An exit that is on the screen by now is older.
			this.look(id, terminal);
			isThere = terminal.presence.registering();
		});
		const number = ++this.events;
		return () =>
			this.safely(() => {
				const ref = parseResumeForm(n.resumeCommand);
				if (ref?.provider !== n.provider.trim().toLowerCase()) return;
				const listed = this.running(id);
				if (listed?.worktreeId !== n.worktreeId) return;
				const terminal = this.terminal(id);
				const { agent, newest, refuted } = terminal;
				if (number < Math.max(newest, refuted[ref.provider])) return;
				if (agent && !agent.exited && agent.provider !== ref.provider) return;
				terminal.newest = number;
				isThere();
				if (agent?.provider === ref.provider) agent.noteLaunch();
				this.offer(terminal, listed, { ref, by: "registration" });
			});
	}

	noteReportedEvent(e: ReportedEvent): void {
		this.safely(() => {
			if (e.type === "resolution") {
				this.append({
					type: "shown",
					ts: e.ts,
					worktreeId: e.worktreeId,
					state: e.after?.state ?? "none",
					source: e.after?.source ?? "none",
				});
			} else if (e.type === "mcp") {
				const { ts, worktreeId, state } = e;
				const key = JSON.stringify([worktreeId, state]);
				const after = this.lastReports.get(key);
				this.lastReports.set(key, ts);
				void this.attribute(worktreeId, state, ts, after).then(
					(attribution) =>
						this.append({
							type: "report",
							ts,
							worktreeId,
							state,
							attribution,
						}),
					() => {},
				);
			}
		});
	}

	dispose(): Promise<void> | undefined {
		this.safely(() => {
			if (this.disposed) return;
			this.disposed = true;
			for (const terminal of this.terminals.values()) {
				terminal.agent?.dispose();
				this.forget(terminal);
			}
			this.terminals.clear();
			this.store.stop();
		});
		// A write already in flight owns the folder lock until it finishes.
		return this.store.flush?.();
	}

	/** Nothing this service meets may reach the code that called it. */
	private safely(work: () => void): void {
		try {
			if (!this.disposed) work();
		} catch {
			// Not logged: an error may quote a screen or a transcript.
		}
	}

	private append(record: CaptureRecord): void {
		this.safely(() => this.store.append(record));
	}

	private running(id: string): ListedTerminal | undefined {
		return this.source
			?.listSessions()
			.find((s) => s.id === id && s.status === "running");
	}

	private mirrorOf(id: string): ShadowMirror | undefined {
		try {
			return this.source?.getMirror(id);
		} catch {
			return undefined;
		}
	}

	/** Shows the terminal's record what is on the screen now. */
	private readFrame(id: string, { presence }: Terminal): ScreenFrame | null {
		const mirror = this.mirrorOf(id);
		if (!mirror) return null;
		const frame = frameFromMirror(mirror);
		this.safely(() => presence.see(frame));
		return frame;
	}

	/**
	 * The same between samples. A tracker believes a screen only once it has
	 * settled, and what comes next may be newer than an exit that it has yet to see.
	 */
	private look(id: string, terminal: Terminal): void {
		this.safely(() => {
			const { newest } = terminal;
			this.readFrame(id, terminal);
			if (terminal.newest !== newest) terminal.agent?.sampleNow();
		});
	}

	/** Without a tracker, output is looked at only to know if an agent is there. */
	private lookSoon(id: string, terminal: Terminal): void {
		if (terminal.look) return;
		const now = () => {
			if (this.terminals.get(id) !== terminal || terminal.agent) return;
			this.look(id, terminal);
		};
		const handle = this.context.clock.setTimer(() => {
			// Output that comes while the last is parsed needs a look of its own.
			terminal.look = null;
			void (async () => this.mirrorOf(id)?.drained())().then(now, now);
		}, SAMPLE_INTERVAL_MS);
		terminal.look = { handle };
	}

	private cancelLook(terminal: Terminal): void {
		if (terminal.look) this.context.clock.clearTimer(terminal.look.handle);
		terminal.look = null;
	}

	private forget(terminal: Terminal): void {
		this.cancelLook(terminal);
		terminal.presence.drop();
	}

	private terminal(id: string): Terminal {
		const known = this.terminals.get(id);
		if (known) return known;
		const number = ++this.events;
		const terminal: Terminal = {
			createdAt: this.context.clock.now(),
			launchedAt: null,
			newest: number,
			refuted: { claude: 0, codex: 0 },
			published: null,
			agent: null,
			hadAgent: false,
			presence: new AgentPresence(
				linesOfMirror(() => this.mirrorOf(id)),
				() => {
					terminal.newest = ++this.events;
					terminal.agent?.unclaim();
					this.dropWaiting(id, terminal);
				},
			),
			replacedLeftAt: null,
			generation: 1,
			waiting: null,
			look: null,
		};
		this.terminals.set(id, terminal);
		return terminal;
	}

	private track(
		terminal: Terminal,
		listed: ListedTerminal,
		provider: AttentionProvider,
	): void {
		const freeSince = terminal.hadAgent
			? (terminal.replacedLeftAt ?? this.context.clock.now())
			: terminal.createdAt;
		const agent = new ShadowAgent(this.context, {
			workspaceId: listed.workspaceId,
			worktreeId: listed.worktreeId,
			terminalSessionId: listed.id,
			provider,
			startedAt: Math.max(freeSince, terminal.launchedAt ?? freeSince),
			generation: terminal.generation,
			presence: terminal.presence,
			readFrame: () => this.readFrame(listed.id, terminal),
		});
		this.cancelLook(terminal);
		terminal.agent = agent;
		terminal.hadAgent = true;
		if (terminal.waiting) this.offer(terminal, listed, terminal.waiting);
		// The screen may already show something, and stay as it is.
		agent.sampleWhenParsed();
	}

	/** Binds now if the terminal's agent is that provider's, else keeps it. */
	private offer(
		terminal: Terminal,
		listed: ListedTerminal,
		name: NonNullable<Terminal["waiting"]>,
	): void {
		const { agent } = terminal;
		const { ref } = name;
		if (agent?.provider === ref.provider) {
			terminal.waiting = null;
			if (agent.claim(ref)) this.withdrawIfShared(ref);
			return;
		}
		agent?.unclaim();
		terminal.waiting = name;
		// Claimed at once: its agent can finish a turn before it is published.
		this.context.bindings.claim(
			{
				workspaceId: listed.workspaceId,
				worktreeId: listed.worktreeId,
				terminalSessionId: listed.id,
				provider: ref.provider,
				generation: terminal.generation,
			},
			ref,
		);
		this.withdrawIfShared(ref);
	}

	private dropWaiting(id: string, terminal: Terminal): void {
		if (!terminal.waiting) return;
		terminal.waiting = null;
		this.context.bindings.release(id);
	}

	private withdrawIfShared(ref: ConversationRef): void {
		const claimants = this.context.bindings.claimants(ref);
		if (claimants.length < 2) return;
		for (const id of claimants) {
			this.terminals.get(id)?.agent?.withdrawTranscriptVerdict();
		}
	}

	/** Whose report this is, judged by who is in the worktree as it arrives. */
	private async attribute(
		worktreeId: string,
		state: string,
		atMs: number,
		after: number | undefined,
	): Promise<ReportAttribution> {
		const agents: Terminal[] = [];
		let unpublished = false;
		for (const listed of this.source?.listSessions() ?? []) {
			if (listed.worktreeId !== worktreeId || listed.status !== "running") {
				continue;
			}
			const terminal = this.terminals.get(listed.id);
			if (!terminal?.published) unpublished = true;
			else if (terminal.published.agentDetected && !terminal.agent?.exited) {
				agents.push(terminal);
			}
		}
		const [only, second] = agents;
		if (!only) return { kind: "ambiguous", reason: "no-agent" };
		if (second) return { kind: "ambiguous", reason: "several-agents" };
		if (unpublished) {
			return { kind: "ambiguous", reason: "unpublished-terminal" };
		}
		return only.agent
			? only.agent.attribute(state, atMs, after)
			: { kind: "ambiguous", reason: "unbound" };
	}
}
