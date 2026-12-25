import { basename } from "node:path";
import { Terminal } from "@xterm/headless";
import * as pty from "node-pty";
import { TERMINAL_SESSION_ENV_VAR } from "../../../shared/contracts/terminal-env.js";
import {
	adapterById,
	AgentStateDetector,
	frameFromBuffer,
	resolveAdapter,
	type AgentRunVerdict,
} from "../../../services/attention/detector/index.js";
import { HookReceiver } from "../../../services/attention/hook-receiver.js";
import type { Notice } from "./os-notify.js";
import { NoticePolicy, type NoticeSettings } from "./policy.js";

// `phingoo-notify run -- <agent …>`: run the agent in a pty, pass every byte
// through to the user's terminal untouched, and read a headless copy of the
// screen with the same detector the app uses.

export type RunOptions = {
	command: string;
	args: string[];
	cwd: string;
	env: Record<string, string | undefined>;
	/** Adapter id override (`--agent claude`); default: from the command. */
	agent?: string | null;
	cols: number;
	rows: number;
	/** The user's terminal. */
	output: { write(data: string): unknown };
	input?: {
		on(event: "data", cb: (data: Buffer | string) => void): unknown;
		setRawMode?(raw: boolean): unknown;
		resume?(): unknown;
		pause?(): unknown;
		isTTY?: boolean;
	} | null;
	/** Called with (cols, rows) subscriber; returns an unsubscribe. */
	onResize?: (cb: (cols: number, rows: number) => void) => () => void;
	notify: (notice: Notice) => void;
	settings?: NoticeSettings;
	/** Spool directory to follow for this session's hook events; null = off. */
	spoolDir?: string | null;
	onVerdict?: (verdict: AgentRunVerdict) => void;
	now?: () => number;
	sampleMs?: number;
};

export function runWrapped(opts: RunOptions): Promise<number> {
	const now = opts.now ?? Date.now;
	const adapter =
		(opts.agent ? adapterById(opts.agent) : null) ??
		resolveAdapter([opts.command, ...opts.args].join(" "));
	const detector = new AgentStateDetector(adapter, now());
	const label =
		adapter.id === "generic" ? basename(opts.command) : adapter.label;
	const policy = new NoticePolicy(
		"run",
		label,
		basename(opts.cwd),
		opts.settings,
	);

	const term = new Terminal({
		cols: opts.cols,
		rows: opts.rows,
		allowProposedApi: true,
		scrollback: 0,
	});
	let title: string | null = null;
	term.onTitleChange((t) => {
		title = t;
	});

	// Hooks of the wrapped agent (if installed) are matched to this run by the
	// same variable the app puts in its terminals.
	const sessionId =
		opts.env[TERMINAL_SESSION_ENV_VAR] ??
		`notify-${process.pid}-${now().toString(36)}`;
	const env: Record<string, string> = {};
	for (const [k, v] of Object.entries(opts.env))
		if (v !== undefined) env[k] = v;
	env[TERMINAL_SESSION_ENV_VAR] = sessionId;

	let last = "unknown";
	const consider = (verdict: AgentRunVerdict): void => {
		if (verdict.state !== last) {
			last = verdict.state;
			opts.onVerdict?.(verdict);
		}
		const notice = policy.next(verdict.state, verdict.detail);
		if (notice) opts.notify(notice);
	};

	const receiver =
		opts.spoolDir === null
			? null
			: new HookReceiver({
					dir: opts.spoolDir,
					env: opts.env,
					onEvent: ({ event, signal }) => {
						if (signal && event.terminalSessionId === sessionId) {
							consider(detector.pushSignal(signal));
						}
					},
				});

	return new Promise<number>((resolve, reject) => {
		let child: pty.IPty;
		try {
			child = pty.spawn(opts.command, opts.args, {
				name: env.TERM ?? "xterm-256color",
				cols: opts.cols,
				rows: opts.rows,
				cwd: opts.cwd,
				env,
			});
		} catch (err) {
			term.dispose();
			reject(err instanceof Error ? err : new Error(String(err)));
			return;
		}
		receiver?.start();

		let dirty = false;
		let exited = false;
		child.onData((data) => {
			opts.output.write(data); // the mirror: byte for byte
			term.write(data);
			dirty = true;
		});
		const sample = (): void => {
			if (exited) return;
			if (!dirty) {
				consider(detector.poll(now()));
				return;
			}
			dirty = false;
			// The empty write's callback runs once xterm has parsed all output.
			term.write("", () => {
				if (exited) return;
				const frame = frameFromBuffer(
					term.buffer.active,
					{ cols: term.cols, rows: term.rows },
					{ title },
				);
				consider(detector.pushFrame(frame, now()));
			});
		};
		const timer = setInterval(sample, opts.sampleMs ?? 100);

		const input = opts.input ?? null;
		if (input) {
			if (input.isTTY) input.setRawMode?.(true);
			input.resume?.();
			input.on("data", (d) => {
				if (!exited)
					child.write(typeof d === "string" ? d : d.toString("utf8"));
			});
		}
		const stopResize = opts.onResize?.((cols, rows) => {
			if (exited) return;
			try {
				child.resize(cols, rows);
				term.resize(cols, rows);
			} catch {
				// the child is on its way out
			}
		});

		child.onExit(({ exitCode }) => {
			exited = true;
			clearInterval(timer);
			stopResize?.();
			receiver?.stop();
			if (input?.isTTY) input.setRawMode?.(false);
			input?.pause?.();
			consider(detector.pushExit(exitCode, now()));
			term.dispose();
			resolve(exitCode);
		});
	});
}
