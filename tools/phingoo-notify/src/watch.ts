import { basename } from "node:path";
import { adapterById } from "../../../services/attention/detector/index.js";
import {
	ExternalSessionWatcher,
	type ExternalSession,
} from "../../../services/attention/external-session-watcher.js";
import { HookReceiver } from "../../../services/attention/hook-receiver.js";
import type { Notice } from "./os-notify.js";
import { NoticePolicy, type NoticeSettings } from "./policy.js";

// `phingoo-notify watch`: follow agent sessions running in OTHER terminals,
// from the hook spool and from transcript files. No screen is available for
// them — see the limits in services/attention/transcript/*.ts.

export type WatchOptions = {
	home?: string;
	env?: Record<string, string | undefined>;
	spoolDir?: string;
	notify: (notice: Notice) => void;
	log?: (line: string) => void;
	settings?: NoticeSettings;
	now?: () => number;
	/** Timers off: the caller drives `tick()` (tests). */
	manual?: boolean;
};

export type WatchHandle = {
	tick(): void;
	sessions(): ExternalSession[];
	stop(): void;
};

export function startWatch(opts: WatchOptions): WatchHandle {
	const policies = new Map<string, NoticePolicy>();
	// What the first scan finds is history (a turn that ended before we
	// started); it sets each session's baseline but raises nothing.
	let priming = true;
	const label = (cli: string) => adapterById(cli)?.label ?? cli;
	const watcher = new ExternalSessionWatcher({
		home: opts.home,
		now: opts.now,
		onChange: ({ session, removed }) => {
			if (removed) {
				policies.delete(session.key);
				opts.log?.(`${label(session.cli)} ${session.cwd ?? ""}: ended`);
				return;
			}
			let policy = policies.get(session.key);
			if (!policy) {
				policy = new NoticePolicy(
					session.key,
					label(session.cli),
					session.cwd ? basename(session.cwd) : null,
					opts.settings,
				);
				policies.set(session.key, policy);
			}
			const { state, detail } = session.verdict;
			opts.log?.(
				`${label(session.cli)} ${session.cwd ?? ""}: ${state}${detail ? ` — ${detail}` : ""}`,
			);
			const notice = policy.next(state, detail);
			if (notice && !priming) opts.notify(notice);
		},
	});
	const receiver = new HookReceiver({
		home: opts.home,
		env: opts.env,
		dir: opts.spoolDir,
		now: opts.now,
		watch: !opts.manual,
		pollMs: opts.manual ? 0 : undefined,
		onEvent: (received) => watcher.ingestHook(received),
	});
	receiver.start();
	watcher.scanOnce();
	priming = false;
	if (!opts.manual) watcher.start();
	return {
		tick() {
			receiver.readOnce();
			watcher.scanOnce();
		},
		sessions: () => watcher.sessions(),
		stop() {
			receiver.stop();
			watcher.stop();
		},
	};
}
