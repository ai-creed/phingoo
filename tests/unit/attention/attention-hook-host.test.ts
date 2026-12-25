// @vitest-environment node
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	AttentionDetectorService,
	type AttentionVerdictChange,
} from "../../../services/attention/attention-detector-service";
import {
	AttentionHookHost,
	type ExternalSessionWatcherLike,
	type HookReceiverLike,
} from "../../../services/attention/attention-hook-host";
import type {
	ExternalSessionChange,
	ExternalSessionWatcherOptions,
} from "../../../services/attention/external-session-watcher";
import {
	HookReceiver,
	type HookReceiverOptions,
	type ReceivedHookEvent,
} from "../../../services/attention/hook-receiver";
import { FakeClock, FakeMirror, SPINNER, fakeAdapters } from "./helpers/fakes";

describe("AttentionHookHost", () => {
	describe("lifecycle (fakes)", () => {
		function setup(enabled?: boolean) {
			const log: string[] = [];
			const receivers: HookReceiverOptions[] = [];
			const watchers: ExternalSessionWatcherOptions[] = [];
			const ingested: ReceivedHookEvent[] = [];
			const external: ExternalSessionChange[] = [];
			const host = new AttentionHookHost({
				sink: {
					pushSignal: () => ({ delivered: false, reason: "unknown-session" }),
				},
				isOwned: () => false,
				onExternalChange: (c) => external.push(c),
				enabled,
				createReceiver: (options): HookReceiverLike => {
					receivers.push(options);
					return {
						start: () => log.push("receiver.start"),
						stop: () => log.push("receiver.stop"),
					};
				},
				createWatcher: (options): ExternalSessionWatcherLike => {
					const n = watchers.push(options);
					return {
						start: () => log.push(`watcher${n}.start`),
						stop: () => log.push(`watcher${n}.stop`),
						ingestHook: (r) => ingested.push(r),
					};
				},
			});
			return { host, log, receivers, watchers, ingested, external };
		}
		const change = (key: string): ExternalSessionChange => ({
			session: {
				key,
				cli: "claude",
				sessionId: key,
				cwd: "/x",
				transcriptPath: null,
				verdict: {
					state: "waiting",
					since: 1,
					source: "hook",
					rule: "hook.needs-input",
					detail: null,
				},
				lastEventAt: 1,
				seenVia: { hook: true, transcript: false },
			},
			previous: null,
			removed: false,
		});

		it("starts with the app and stops on dispose", () => {
			const { host, log } = setup();
			expect(host.isRunning()).toBe(true);
			expect(log).toEqual(["receiver.start", "watcher1.start"]);
			host.dispose();
			expect(log.slice(2)).toEqual(["receiver.stop", "watcher1.stop"]);
			// Disposed for good.
			host.setEnabled(true);
			expect(host.isRunning()).toBe(false);
			expect(log).toHaveLength(4);
		});

		it("does nothing at all while disabled", () => {
			const { host, log, watchers } = setup(false);
			expect(host.isRunning()).toBe(false);
			expect(log).toEqual([]);
			expect(watchers).toHaveLength(0);
		});

		it("follows the detector setting, with a fresh watcher per start", () => {
			const { host, log, watchers } = setup();
			host.setEnabled(true); // already running: no second start
			host.setEnabled(false);
			host.setEnabled(false);
			host.setEnabled(true);
			expect(log).toEqual([
				"receiver.start",
				"watcher1.start",
				"receiver.stop",
				"watcher1.stop",
				"receiver.start",
				"watcher2.start",
			]);
			expect(watchers).toHaveLength(2);
		});

		it("tails only new events, backed by a slow poll, and feeds the watcher", () => {
			const { receivers, watchers, ingested } = setup();
			expect(receivers[0].from).toBe("end");
			expect(receivers[0].pollMs).toBeGreaterThanOrEqual(1_000);
			expect(watchers[0].pollMs).toBeGreaterThanOrEqual(1_000);
			expect(watchers[0].discoverMs).toBeGreaterThanOrEqual(10_000);
			const received = { event: {}, signal: null, result: null };
			receivers[0].onEvent?.(received as ReceivedHookEvent);
			expect(ingested).toEqual([received]);
		});

		it("forwards external changes only from the watcher that is running", () => {
			const { host, watchers, external } = setup();
			watchers[0].onChange?.(change("a"));
			expect(external.map((c) => c.session.key)).toEqual(["a"]);
			host.setEnabled(false);
			watchers[0].onChange?.(change("late"));
			host.setEnabled(true);
			watchers[0].onChange?.(change("stale-watcher"));
			watchers[1].onChange?.(change("b"));
			expect(external.map((c) => c.session.key)).toEqual(["a", "b"]);
		});
	});

	describe("end to end over a real spool directory", () => {
		let dir: string;
		beforeEach(() => {
			dir = mkdtempSync(join(tmpdir(), "phingoo-host-"));
			mkdirSync(dir, { recursive: true });
		});
		afterEach(() => rmSync(dir, { recursive: true, force: true }));

		it("routes a hook from an app terminal to that session and one from elsewhere to the external watcher", () => {
			const clock = new FakeClock();
			const mirror = new FakeMirror(SPINNER);
			const detector = new AttentionDetectorService({
				getMirror: () => mirror,
				now: clock.now,
				setTimer: clock.setTimer,
				clearTimer: clock.clearTimer,
				adapters: fakeAdapters(),
				externalSessions: false,
			});
			const verdicts: AttentionVerdictChange[] = [];
			detector.onVerdict((c) => verdicts.push(c));
			detector.track({
				terminalSessionId: "term-1",
				command: "claude",
				label: "claude",
				provider: "claude",
				worktreeId: "wt-1",
				cwd: "/repo/wt-1",
			});
			clock.advance(0);
			expect(verdicts.map((v) => v.verdict.state)).toEqual(["working"]);

			const external: ExternalSessionChange[] = [];
			let receiver: HookReceiver | null = null;
			const host = new AttentionHookHost({
				sink: detector,
				isOwned: ({ cli, cwd }) =>
					cwd !== null && detector.ownsAgentAt(cwd, cli),
				onExternalChange: (c) => external.push(c),
				now: clock.now,
				transcriptRoots: {},
				createReceiver: (options) => {
					receiver = new HookReceiver({
						...options,
						dir,
						watch: false,
						pollMs: 0,
					});
					return receiver;
				},
				prune: () => {},
			});
			const write = (o: Record<string, unknown>) =>
				appendFileSync(
					join(dir, `${String(o.cli)}.jsonl`),
					`${JSON.stringify(o)}\n`,
				);
			const ts = Math.floor(clock.time / 1000);

			// 1. Claude inside the app terminal asks for permission.
			clock.advance(2_000);
			write({
				ts,
				cli: "claude",
				event: "PermissionRequest",
				tsid: "term-1",
				payload: { session_id: "s-in", cwd: "/repo/wt-1", tool_name: "Bash" },
			});
			receiver!.readOnce();
			expect(verdicts.at(-1)).toMatchObject({
				key: "term-1",
				verdict: { state: "waiting", source: "hook" },
			});
			expect(external).toEqual([]);

			// 2. A hook with no terminal id from the same directory and CLI is
			// that same agent (e.g. a subshell that lost the variable): owned.
			write({
				ts,
				cli: "claude",
				event: "PreToolUse",
				tsid: "",
				payload: { session_id: "s-in", cwd: "/repo/wt-1", tool_name: "Read" },
			});
			receiver!.readOnce();
			expect(external).toEqual([]);

			// 3. Codex in some other terminal, another directory: external.
			write({
				ts,
				cli: "codex",
				event: "PermissionRequest",
				tsid: "",
				payload: {
					hook_event_name: "PermissionRequest",
					session_id: "s-out",
					cwd: "/elsewhere",
					tool_name: "shell",
				},
			});
			receiver!.readOnce();
			expect(external).toHaveLength(1);
			expect(external[0]).toMatchObject({
				removed: false,
				session: {
					cli: "codex",
					cwd: "/elsewhere",
					verdict: { state: "waiting" },
				},
			});
			// The detector service itself did not grow an external session.
			expect(detector.size).toBe(1);
			host.dispose();
			detector.dispose();
		});
	});
});
