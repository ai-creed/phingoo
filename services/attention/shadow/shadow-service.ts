import type { AttentionClock } from "../candidate-tracker.js";
import { ConversationBindings } from "../conversation/bindings.js";
import {
	type ConversationRef,
	parseResumeForm,
} from "../conversation/resume-form.js";
import { isEmptyPrompt } from "../screen/codex.js";
import { frameFromMirror } from "../screen/frame.js";
import { readerFor } from "../screen/index.js";
import { isAgents } from "../screen/lines.js";
import type { AttentionProvider, ScreenReading } from "../types.js";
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
	 * The last thing to say which conversation it holds. Numbered as the service
	 * hears of them, since several can fall into one millisecond.
	 */
	newest: {
		event: "creation" | "exit" | "launch" | "registration";
		number: number;
	};
	published: AgentNotice | null;
	agent: ShadowAgent | null;
	hadAgent: boolean;
	/**
	 * Whether an agent registered or was seen here, by a tracker since replaced,
	 * and nothing has said since that it left.
	 */
	holdsAgent: boolean;
	/** The number of the last time a tracker of each CLI was closed. */
	closed: Partial<Record<AttentionProvider, number>>;
	/** When the last agent left, if it had when it was replaced. */
	replacedLeftAt: number | null;
	/** Counted on over the terminal's trackers, so no two turns share a name. */
	generation: number;
	/** A conversation named, and claimed, before its agent was published. */
	waiting: ConversationRef | null;
};

const PROVIDERS: readonly AttentionProvider[] = ["claude", "codex"];
const ONE_LINE = /^([^\r\n]*)(?:\r\n|\r|\n)$/;

function trackedProvider(notice: AgentNotice): AttentionProvider | null {
	const { agentDetected, provider } = notice;
	return agentDetected && (provider === "claude" || provider === "codex")
		? provider
		: null;
}

/**
 * Watches the app's terminals and writes down what a candidate detector would
 * have said, next to what the agents report and what the app shows. It only
 * reads the terminals, and nothing it concludes reaches the app.
 */
export class AttentionShadowService {
	private readonly store: Pick<CaptureStore, "append" | "stop">;
	private readonly context: ShadowContext;
	private readonly terminals = new Map<string, Terminal>();
	/** The time of each worktree's last report of each state. */
	private readonly lastReports = new Map<string, number>();
	private source: TerminalSource | null = null;
	/** How many creations, exits, launches and registrations there were. */
	private events = 0;
	private disposed = false;

	constructor(d: {
		store: Pick<CaptureStore, "append" | "stop">;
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
			mirrorOf: (id) => this.source?.getMirror(id),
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
		this.safely(() => this.terminals.get(id)?.agent?.noteOutput());
	}

	noteTerminalExit(id: string): void {
		this.safely(() => {
			const terminal = this.terminals.get(id);
			if (!terminal) return;
			terminal.agent?.end();
			this.dropWaiting(id, terminal);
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
			terminal.published = { ...n };
			const provider = trackedProvider(n);
			const { agent } = terminal;
			if ((agent?.provider ?? null) === provider) return;
			if (agent) {
				terminal.replacedLeftAt = agent.leftAt;
				terminal.holdsAgent ||= agent.running;
				terminal.closed[agent.provider] = ++this.events;
				terminal.generation = agent.close() + 1;
			}
			if (!n.agentDetected) terminal.holdsAgent = false;
			terminal.agent = null;
			if (!provider) return;
			this.track(terminal, listed, provider);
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
			// Typed to an agent, it is a message and not a command.
			if (terminal.agent?.running) return;
			const { leftAt } = terminal.agent ?? { leftAt: terminal.replacedLeftAt };
			const left = leftAt !== null && terminal.newest.event === "exit";
			const shown = this.onScreen(id, left, terminal.agent?.exited ?? false);
			if (shown === "agent" || (terminal.holdsAgent && shown !== "exit")) {
				return;
			}
			const now = this.context.clock.now();
			terminal.holdsAgent = false;
			terminal.launchedAt = now;
			terminal.newest = { event: "launch", number: ++this.events };
			if (terminal.agent?.provider === program) terminal.agent.noteLaunch(now);
			const ref = parseResumeForm(line as string);
			if (ref) {
				this.offer(terminal, listed, ref);
			} else {
				this.dropWaiting(id, terminal);
				terminal.agent?.unclaim();
			}
		});
	}

	/** Told as one is sent. It counts once the result is called: the app took it. */
	registrationSent(n: RegistrationNotice): () => void {
		const number = ++this.events;
		return () =>
			this.safely(() => {
				const ref = parseResumeForm(n.resumeCommand);
				if (ref?.provider !== n.provider.trim().toLowerCase()) return;
				const listed = this.running(n.terminalSessionId);
				if (listed?.worktreeId !== n.worktreeId) return;
				const terminal = this.terminal(n.terminalSessionId);
				const closed = terminal.closed[ref.provider] ?? 0;
				if (number < Math.max(terminal.newest.number, closed)) return;
				const { agent } = terminal;
				if (agent && !agent.exited && agent.provider !== ref.provider) return;
				terminal.newest = { event: "registration", number };
				terminal.holdsAgent = true;
				if (agent?.provider === ref.provider) agent.noteLaunch();
				this.offer(terminal, listed, ref);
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

	dispose(): void {
		this.safely(() => {
			if (this.disposed) return;
			this.disposed = true;
			for (const { agent } of this.terminals.values()) agent?.dispose();
			this.terminals.clear();
			this.store.stop();
		});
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

	/**
	 * What the screen says now of either CLI. A tracker believes a screen only
	 * once it has settled, and a terminal may be published late or as another's.
	 * An input box that a shell could have drawn is one that is being drawn, but
	 * where the agent `left` it is the shell's, or what the agent left there. Below
	 * an exit that its tracker has `counted`, another one can be drawing its own.
	 */
	private onScreen(
		id: string,
		left: boolean,
		counted: boolean,
	): "agent" | "exit" | null {
		try {
			const mirror = this.source?.getMirror(id);
			const frame = mirror && frameFromMirror(mirror);
			if (!frame) return null;
			const readings = PROVIDERS.map((p) => readerFor(p).read(frame));
			const isDrawing = !left && !isEmptyPrompt(frame);
			const isAgentIn = (reading: ScreenReading) => {
				const found = (counted && reading.exit?.otherwise) || reading;
				return isAgents(found) || (found.shellLike && isDrawing);
			};
			if (readings.some(isAgentIn)) return "agent";
			return readings.some((r) => r.state === "exited") ? "exit" : null;
		} catch {
			return null;
		}
	}

	private terminal(id: string): Terminal {
		let terminal = this.terminals.get(id);
		if (!terminal) {
			terminal = {
				createdAt: this.context.clock.now(),
				launchedAt: null,
				newest: { event: "creation", number: ++this.events },
				published: null,
				agent: null,
				hadAgent: false,
				holdsAgent: false,
				closed: {},
				replacedLeftAt: null,
				generation: 1,
				waiting: null,
			};
			this.terminals.set(id, terminal);
		}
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
			onExit: () => {
				terminal.newest = { event: "exit", number: ++this.events };
				terminal.holdsAgent = false;
				this.dropWaiting(listed.id, terminal);
			},
		});
		terminal.agent = agent;
		terminal.hadAgent = true;
		const { waiting } = terminal;
		if (waiting?.provider === provider) this.offer(terminal, listed, waiting);
		else this.dropWaiting(listed.id, terminal);
		// The screen may already show something, and stay as it is.
		agent.sampleWhenParsed();
	}

	/** Binds now if the terminal's agent is that provider's, else keeps it. */
	private offer(
		terminal: Terminal,
		listed: ListedTerminal,
		ref: ConversationRef,
	): void {
		const { agent } = terminal;
		if (agent?.provider === ref.provider) {
			terminal.waiting = null;
			if (agent.claim(ref)) this.withdrawIfShared(ref);
			return;
		}
		agent?.unclaim();
		terminal.waiting = ref;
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
