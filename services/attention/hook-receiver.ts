import type { AgentSignal } from "./detector/types.js";
import type {
	AttentionSignalResult,
	AttentionSignalSink,
} from "./attention-detector-service.js";
import { spoolDir, type PathEnv } from "./attention-paths.js";
import { HOOK_NORMALIZERS } from "./hook-normalizer-registry.js";
import { normalizeHook, type HookNormalizer } from "./hook-normalizers.js";
import { SpoolTailer, type SpoolEvent } from "./spool.js";

// Receives agent hook events and turns them into detector signals.
//
// "Endpoint" here is the spool directory, deliberately not a socket: a hook
// must never fail or wait because the app is closed, and a file append is the
// one transport every CLI's hook runner, every sandbox and every OS allows
// without a port or a dependency. The receiver is loopback by construction —
// nothing listens on a network interface at all. Latency is the file-watch
// delay (milliseconds; a 500 ms poll backs it up).
//
// Routing, most specific first:
// 1. the hook ran inside a Phingoo terminal -> that terminal session
//    (`PHINGOO_TERMINAL_SESSION_ID` is in every app pty's environment);
// 2. otherwise by working directory, which the sink resolves to the one
//    tracked agent there or to an "external" session (an agent running in
//    some other terminal).

export type ReceivedHookEvent = {
	event: SpoolEvent;
	/** Null when this CLI event carries no state information. */
	signal: AgentSignal | null;
	/** How the sink routed it; null without a sink or without a signal. */
	result: AttentionSignalResult | null;
};

export type HookReceiverOptions = PathEnv & {
	/** Override the spool directory (tests, the standalone notifier). */
	dir?: string;
	/** In-app detector service; optional so the receiver also runs standalone. */
	sink?: AttentionSignalSink;
	/** Per-CLI normalizers; default: the registry (proven ones, then built-in). */
	normalizers?: Readonly<Record<string, HookNormalizer>>;
	/** Called for every spooled event, routed or not. */
	onEvent?: (received: ReceivedHookEvent) => void;
	now?: () => number;
	from?: "end" | "start";
	pollMs?: number;
	watch?: boolean;
};

/** A hook's clock is whole seconds; within this window trust our own. */
const LIVE_WINDOW_MS = 2_500;

export class HookReceiver {
	readonly dir: string;
	private readonly tailer: SpoolTailer;
	private readonly now: () => number;
	private lastAt = 0;

	constructor(private readonly opts: HookReceiverOptions = {}) {
		this.dir = opts.dir ?? spoolDir(opts);
		this.now = opts.now ?? Date.now;
		this.tailer = new SpoolTailer({
			dir: this.dir,
			onEvent: (event) => this.handle(event),
			from: opts.from,
			pollMs: opts.pollMs,
			watch: opts.watch,
		});
	}

	start(): void {
		this.tailer.start();
	}

	stop(): void {
		this.tailer.stop();
	}

	/** Drain the spool now (tests; also the fs.watch callback path). */
	readOnce(): number {
		return this.tailer.readOnce();
	}

	/**
	 * When the event happened, in ms. Live events get the receiver's clock
	 * (the hook only wrote the second), backlog keeps the hook's own second;
	 * either way time never runs backwards within the stream, so the
	 * detector's "newest change wins" sees events in the order they occurred.
	 */
	private eventTime(event: SpoolEvent): number {
		const now = this.now();
		const live = now >= event.ts && now - event.ts < LIVE_WINDOW_MS;
		const at = Math.max(live ? now : event.ts, this.lastAt);
		this.lastAt = at;
		return at;
	}

	handle(event: SpoolEvent): ReceivedHookEvent {
		const at = this.eventTime(event);
		// A payload that does not name its own event (neither `hook_event_name`
		// nor a `type`) gets the name the hook was registered under.
		const raw = event.payload;
		const payload =
			raw &&
			typeof raw === "object" &&
			!("hook_event_name" in raw) &&
			!("type" in raw)
				? { hook_event_name: event.event, ...raw }
				: raw;
		const signal = normalizeHook(
			event.cli,
			payload,
			at,
			this.opts.normalizers ?? HOOK_NORMALIZERS,
		);
		let result: AttentionSignalResult | null = null;
		if (signal && this.opts.sink) {
			const options = { adapterId: event.cli };
			if (event.terminalSessionId) {
				result = this.opts.sink.pushSignal(
					{ terminalSessionId: event.terminalSessionId },
					signal,
					options,
				);
			}
			// A terminal id the app no longer tracks (closed pane, another
			// app instance) falls back to the working directory.
			if ((!result || !result.delivered) && event.cwd) {
				result = this.opts.sink.pushSignal({ cwd: event.cwd }, signal, options);
			}
		}
		const received: ReceivedHookEvent = { event, signal, result };
		this.opts.onEvent?.(received);
		return received;
	}
}
