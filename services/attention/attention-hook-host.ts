import type { AttentionSignalSink } from "./attention-detector-service.js";
import {
	ExternalSessionWatcher,
	type ExternalSessionChange,
	type ExternalSessionWatcherOptions,
} from "./external-session-watcher.js";
import { HookReceiver, type HookReceiverOptions } from "./hook-receiver.js";
import { pruneSpool } from "./spool.js";

// Runs the hook side of the attention detector inside the app: the spool
// tail (`HookReceiver`) feeding the detector service, and the
// `ExternalSessionWatcher` that follows agents started outside the app's own
// terminals. Owns only their lifecycle — when they run and that they stop —
// so Electron main has one object to start, switch and dispose.
//
// Idle cost: the receiver holds one fs.watch on the spool directory plus a
// slow safety poll (a readdir and one stat per spool file); the watcher
// polls only transcripts that changed in the last few minutes and looks for
// new ones every `discoverMs`. Nothing runs while the host is disabled.

/** The receiver/watcher surface the host drives (fakes in tests). */
export type HookReceiverLike = { start(): void; stop(): void };
export type ExternalSessionWatcherLike = {
	start(): void;
	stop(): void;
	ingestHook: ExternalSessionWatcher["ingestHook"];
};

export type AttentionHookHostDeps = {
	/** Where normalized hook signals go (the detector service). */
	sink: AttentionSignalSink;
	/**
	 * True when the app's own agent terminals already cover the agent that
	 * reports from this directory (see `AttentionDetectorService.ownsAgentAt`).
	 */
	isOwned: NonNullable<ExternalSessionWatcherOptions["isOwned"]>;
	/** A session outside the app changed state, appeared or went away. */
	onExternalChange(change: ExternalSessionChange): void;
	enabled?: boolean;
	/** Safety-net poll of the spool directory; fs.watch is the fast path. */
	spoolPollMs?: number;
	transcriptPollMs?: number;
	discoverMs?: number;
	/** Transcript roots per CLI; default: the usage scanner's (under ~). */
	transcriptRoots?: ExternalSessionWatcherOptions["roots"];
	now?: () => number;
	createReceiver?: (options: HookReceiverOptions) => HookReceiverLike;
	createWatcher?: (
		options: ExternalSessionWatcherOptions,
	) => ExternalSessionWatcherLike;
	/** Startup housekeeping; default: drop week-old rotated spool files. */
	prune?: (dir: string, nowMs: number) => void;
};

export const DEFAULT_SPOOL_POLL_MS = 1_000;
export const DEFAULT_TRANSCRIPT_POLL_MS = 1_000;
export const DEFAULT_DISCOVER_MS = 30_000;

export class AttentionHookHost {
	private readonly receiver: HookReceiverLike;
	/** Built fresh on every start: a stopped watcher's sessions are history. */
	private watcher: ExternalSessionWatcherLike | null = null;
	private running = false;
	private disposed = false;
	private pruned = false;
	private readonly spoolDir: string | null;

	constructor(private readonly deps: AttentionHookHostDeps) {
		const receiver = (deps.createReceiver ?? ((o) => new HookReceiver(o)))({
			sink: deps.sink,
			// Every spooled event also goes to the watcher: it decides whether
			// the session is one of the app's own (routed above) or external.
			onEvent: (received) => this.watcher?.ingestHook(received),
			now: deps.now,
			// Only what happens from now on: a backlog written while the app
			// was closed describes agents that may be long gone.
			from: "end",
			pollMs: deps.spoolPollMs ?? DEFAULT_SPOOL_POLL_MS,
		});
		this.receiver = receiver;
		this.spoolDir =
			"dir" in receiver && typeof receiver.dir === "string"
				? receiver.dir
				: null;
		if (deps.enabled ?? true) this.start();
	}

	isRunning(): boolean {
		return this.running;
	}

	/** Follows `attention.detector`: "legacy" switches the hook side off too. */
	setEnabled(enabled: boolean): void {
		if (enabled) this.start();
		else this.stop();
	}

	dispose(): void {
		this.stop();
		this.disposed = true;
	}

	private start(): void {
		if (this.running || this.disposed) return;
		this.running = true;
		if (!this.pruned && this.spoolDir) {
			this.pruned = true;
			try {
				(this.deps.prune ?? pruneSpool)(
					this.spoolDir,
					(this.deps.now ?? Date.now)(),
				);
			} catch {
				// housekeeping only
			}
		}
		const { deps } = this;
		const watcher = (
			deps.createWatcher ?? ((o) => new ExternalSessionWatcher(o))
		)({
			now: deps.now,
			isOwned: deps.isOwned,
			// A change from a watcher that was since stopped is dropped: a
			// disabled detector vouches for nothing.
			onChange: (change) => {
				if (this.watcher === watcher) deps.onExternalChange(change);
			},
			pollMs: deps.transcriptPollMs ?? DEFAULT_TRANSCRIPT_POLL_MS,
			discoverMs: deps.discoverMs ?? DEFAULT_DISCOVER_MS,
			...(deps.transcriptRoots ? { roots: deps.transcriptRoots } : {}),
		});
		this.watcher = watcher;
		this.receiver.start();
		watcher.start();
	}

	private stop(): void {
		if (!this.running) return;
		this.running = false;
		this.receiver.stop();
		this.watcher?.stop();
		this.watcher = null;
	}
}
