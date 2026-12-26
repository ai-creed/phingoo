// One REAL Codex session (tier `real-model`): the real `codex` binary, signed
// in with a ChatGPT login, working in a throwaway repo. Used by
// codex-real.ts.
//
// Where the truth in `label` events comes from (never from the adapter, never
// from what is on the screen):
//   working  the driver's own Enter that submits a prompt (checked: Codex's
//            `UserPromptSubmit` hook must follow), the hook itself, and the
//            driver's own key that approves a dialog
//   waiting  Codex's `PermissionRequest` hook
//   done     Codex's `Stop` hook; the driver's own Esc that denies an
//            approval or interrupts a turn (checked: the rollout must record
//            `turn_aborted`); rollout `turn_aborted` itself
//   failed   the rollout records `task_complete` for a turn whose `Stop` hook
//            never ran: Codex gave the turn up on an API error (the hook
//            runs before every normal turn end). Planned by running the
//            session on a model name the API refuses.
// The rollout (`$CODEX_HOME/sessions/**/rollout-*.jsonl`) is Codex's own
// transcript; its turn-level `event_msg` lines are copied into events.jsonl
// as `kind: "transcript"` evidence.
import {
	appendFileSync,
	chmodSync,
	copyFileSync,
	existsSync,
	readFileSync,
	readdirSync,
	statSync,
} from "node:fs";
import path from "node:path";
import type { SessionEvent } from "../lib/format.js";
import type { RecorderControl } from "../lib/recorder.js";
import type { Rng, ThrowawayRepo } from "./claude-repos.js";

export type Answer = "yes" | "no" | "always";

export type RealAct =
	/** A question answered from the model's head: no tools. */
	| { kind: "text" }
	/** One read-only command (runs inside the sandbox, no approval). */
	| { kind: "command" }
	/** Several commands in one turn. */
	| { kind: "multi-tool" }
	/** A command that takes 15-40 s. */
	| { kind: "long-command"; resize: boolean }
	/** A command that needs the user (read-only sandbox). */
	| { kind: "approve-command"; answer: Answer; waitSec: number }
	/** A file edit that needs the user (read-only sandbox). */
	| { kind: "approve-patch"; answer: Answer; waitSec: number }
	/** Find the planted bug, fix it, run the test. */
	| { kind: "fix-tests" }
	/** Esc while a command runs. */
	| { kind: "interrupt"; afterSec: number }
	/** A prompt the API refuses (the session runs a model that does not exist). */
	| { kind: "prompt-fails" }
	| {
			kind: "idle";
			variant: "plain" | "draft" | "slash-menu" | "resize";
			seconds: number;
	  };

export type RealPlan = {
	repo: ThrowawayRepo;
	sandbox: "read-only" | "workspace-write";
	/** Start with the folder-trust dialog. */
	trustDialog: boolean;
	brokenModel: boolean;
	exitCleanly: boolean;
	acts: RealAct[];
};

const ESC = "\u001b";

/** Turn-level rollout records kept as evidence (small, no account data). */
const ROLLOUT_EVENTS = new Set([
	"task_started",
	"task_complete",
	"turn_aborted",
	"error",
	"stream_error",
	"exec_approval_request",
	"apply_patch_approval_request",
	"exec_command_begin",
	"exec_command_end",
	"patch_apply_begin",
	"patch_apply_end",
]);

type RolloutLine = {
	timestamp?: string;
	type?: string;
	payload?: Record<string, unknown>;
};

export type RateLimits = {
	usedPercent: number | null;
	reached: string | null;
};

/** Copy the login into a throwaway CODEX_HOME, file to file, never read. */
export function copyLogin(fromHome: string, toHome: string): void {
	const to = path.join(toHome, "auth.json");
	copyFileSync(path.join(fromHome, "auth.json"), to);
	chmodSync(to, 0o600);
}

export class CodexRealSession {
	private readonly hooks: SessionEvent[] = [];
	private readonly rollout: { type: string; at: number }[] = [];
	private readonly offsets = new Map<string, number>();
	private hookLine = 0;
	private poller: NodeJS.Timeout | null = null;
	/** Hook `session_id` of the conversation (set by the first prompt). */
	private sessionId: string | null = null;
	/** Turns whose `Stop` hook ran. */
	private readonly stopped = new Set<string>();
	/** Turns that ended (`task_complete`) without a `Stop` hook. */
	private failedTurns = 0;
	/** What the rollout says the last failed turn died of. */
	private lastError: { message: string; info: string } | null = null;
	readonly limits: RateLimits = { usedPercent: null, reached: null };
	readonly notes: string[] = [];
	abortReason: () => string | null = () => null;

	constructor(
		private readonly ctl: RecorderControl,
		private readonly rng: Rng,
		private readonly plan: RealPlan,
		private readonly home: string,
		private readonly dump: boolean,
	) {}

	// -----------------------------------------------------------------------
	// Evidence

	private label(state: string, basis: string): void {
		this.ctl.event("label", { state, basis });
	}

	private step(name: string, data?: unknown): void {
		this.ctl.event("step", { name, data });
	}

	private pollHooks(): void {
		const lines = readFileSync(this.ctl.eventsFile, "utf8").split("\n");
		// The last element is "" or a partial line: never consume it.
		for (; this.hookLine < lines.length - 1; this.hookLine++) {
			let e: SessionEvent;
			try {
				e = JSON.parse(lines[this.hookLine]) as SessionEvent;
			} catch {
				continue;
			}
			if (e.kind !== "hook") continue;
			const data = (e.data ?? {}) as Record<string, unknown>;
			if (e.name === "UserPromptSubmit") {
				if (typeof data.session_id === "string") {
					this.sessionId = data.session_id;
				}
				this.label("working", "hook.UserPromptSubmit");
			}
			// Hooks of another thread (Codex's own title request) are evidence
			// but say nothing about this conversation.
			if (
				e.name !== "notify" &&
				this.sessionId !== null &&
				typeof data.session_id === "string" &&
				data.session_id !== this.sessionId
			) {
				continue;
			}
			this.hooks.push(e);
			if (e.name === "PermissionRequest") {
				this.label("waiting", "hook.PermissionRequest");
			} else if (e.name === "Stop") {
				if (typeof data.turn_id === "string") this.stopped.add(data.turn_id);
				this.label("done", "hook.Stop");
			}
		}
	}

	private rolloutFiles(): string[] {
		const out: string[] = [];
		const walk = (dir: string) => {
			if (!existsSync(dir)) return;
			for (const name of readdirSync(dir)) {
				const file = path.join(dir, name);
				if (statSync(file).isDirectory()) walk(file);
				else if (/^rollout-.*\.jsonl$/.test(name)) out.push(file);
			}
		};
		walk(path.join(this.home, "sessions"));
		return out;
	}

	private pollRollout(): void {
		for (const file of this.rolloutFiles()) {
			const text = readFileSync(file, "utf8");
			const from = this.offsets.get(file) ?? 0;
			const end = text.lastIndexOf("\n") + 1;
			if (end <= from) continue;
			this.offsets.set(file, end);
			for (const raw of text.slice(from, end).split("\n")) {
				if (!raw) continue;
				let line: RolloutLine;
				try {
					line = JSON.parse(raw) as RolloutLine;
				} catch {
					continue;
				}
				const payload = line.payload;
				if (line.type !== "event_msg" || !payload) continue;
				const type = String(payload.type);
				if (type === "token_count") {
					this.readLimits(payload);
					continue;
				}
				if (!ROLLOUT_EVENTS.has(type)) continue;
				const at = Date.now();
				// Raw line, stamped with the time the driver read it (Codex's
				// own `timestamp` stays inside `data`).
				appendTranscript(this.ctl.eventsFile, at, type, line);
				this.rollout.push({ type, at });
				if (type === "turn_aborted") {
					this.label("done", "transcript.turn_aborted");
				} else if (
					type === "task_complete" &&
					!this.stopped.has(String(payload.turn_id))
				) {
					// The Stop hook runs before every normal turn end (the
					// hooks were polled just before this file was).
					// The record itself carries the API's error when there was one.
					const error = payload.error as
						| { message?: unknown; codex_error_info?: unknown }
						| null
						| undefined;
					this.lastError = error
						? {
								message: String(error.message),
								info: JSON.stringify(error.codex_error_info ?? null),
							}
						: null;
					this.failedTurns++;
					this.label("failed", "transcript.task_complete-without-stop-hook");
				}
			}
		}
	}

	private readLimits(payload: Record<string, unknown>): void {
		const limits = payload.rate_limits as
			| {
					primary?: { used_percent?: number } | null;
					secondary?: { used_percent?: number } | null;
					rate_limit_reached_type?: string | null;
			  }
			| null
			| undefined;
		if (!limits) return;
		const used = Math.max(
			limits.primary?.used_percent ?? 0,
			limits.secondary?.used_percent ?? 0,
		);
		this.limits.usedPercent = Math.max(this.limits.usedPercent ?? 0, used);
		if (limits.rate_limit_reached_type) {
			this.limits.reached = limits.rate_limit_reached_type;
		}
	}

	private poll(): void {
		try {
			this.pollHooks();
			this.pollRollout();
		} catch {
			// A torn read; the next tick sees it whole.
		}
	}

	private count(name: string): number {
		return this.hooks.filter((e) => e.name === name).length;
	}

	private countRollout(type: string): number {
		return this.rollout.filter((e) => e.type === type).length;
	}

	private async until(
		what: string,
		test: () => boolean,
		timeoutMs: number,
	): Promise<void> {
		const deadline = Date.now() + timeoutMs;
		while (!test()) {
			const abort = this.abortReason();
			if (abort) throw new Error(abort);
			if (this.limits.reached) {
				throw new Error(`rate limit reached: ${this.limits.reached}`);
			}
			if (this.ctl.exited) throw new Error(`codex exited while ${what}`);
			if (Date.now() > deadline) throw new Error(`timed out ${what}`);
			await this.ctl.sleep(40);
		}
	}

	private async dumpScreen(tag: string): Promise<void> {
		if (!this.dump) return;
		const lines = await this.ctl.screen();
		while (lines.length && lines[lines.length - 1] === "") lines.pop();
		console.log(
			`----- ${tag} @${this.ctl.elapsedMs()}ms\n${lines.map((l) => `|${l}`).join("\n")}`,
		);
	}

	// -----------------------------------------------------------------------
	// Driving

	private async type(text: string, perCharMs: number): Promise<void> {
		if (perCharMs <= 0) {
			this.ctl.send(text);
			await this.ctl.sleep(250);
			return;
		}
		for (const ch of text) {
			this.ctl.send(ch);
			await this.ctl.sleep(perCharMs);
		}
	}

	/** Type a prompt, submit it, and make sure Codex took it as a prompt. */
	private async submit(text: string): Promise<void> {
		await this.type(text, this.rng.chance(0.3) ? this.rng.int(15, 50) : 0);
		// Driving only: Codex treats a fast burst followed by Enter as a paste,
		// so wait until the draft is painted before Enter.
		const head = text.slice(0, 12).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		await this.ctl.waitFor(new RegExp(`› ${head}`), 15000);
		await this.ctl.sleep(500);
		const before = this.count("UserPromptSubmit");
		this.ctl.send("\r");
		this.label("working", "driver.submit-prompt");
		await this.until(
			"waiting for the UserPromptSubmit hook",
			() => this.count("UserPromptSubmit") > before,
			20000,
		);
	}

	private async answer(answer: Answer): Promise<"continues" | "aborted"> {
		if (answer === "no") {
			// "No, and tell Codex what to do differently (esc)": Codex aborts
			// the turn. The rollout must agree, or the labels are not the truth.
			const before = this.countRollout("turn_aborted");
			this.ctl.send(ESC);
			this.label("done", "driver.denied-approval");
			await this.until(
				"waiting for turn_aborted after the denial",
				() => this.countRollout("turn_aborted") > before,
				10000,
			);
			return "aborted";
		}
		if (answer === "always") {
			// Second option ("…don't ask again…") where the dialog has one.
			this.ctl.send("\u001b[B");
			await this.ctl.sleep(400);
			this.ctl.send("\r");
			this.label("working", "driver.approved-always");
		} else {
			this.ctl.send(this.rng.chance(0.5) ? "y" : "\r");
			this.label("working", "driver.approved");
		}
		return "continues";
	}

	/**
	 * React to the running turn until it ends. The first approval dialog gets
	 * `first`; later ones (the model asking again) are approved.
	 */
	private async runTurn(
		first: { answer: Answer; waitSec: number } | null,
		timeoutMs = 240000,
	): Promise<{ approvals: number; ended: "stop" | "aborted" | "error" }> {
		const stops = this.count("Stop");
		const aborts = this.countRollout("turn_aborted");
		const failed = this.failedTurns;
		let handled = this.count("PermissionRequest");
		let approvals = 0;
		const deadline = Date.now() + timeoutMs;
		for (;;) {
			await this.until(
				"waiting for the turn to end",
				() =>
					this.count("Stop") > stops ||
					this.count("PermissionRequest") > handled ||
					this.countRollout("turn_aborted") > aborts ||
					this.failedTurns > failed,
				Math.max(1000, deadline - Date.now()),
			);
			if (this.count("PermissionRequest") > handled) {
				handled = this.count("PermissionRequest");
				approvals++;
				const how = approvals === 1 && first ? first : null;
				await this.ctl.sleep(600);
				await this.dumpScreen(`approval-${approvals}`);
				await this.ctl.sleep((how?.waitSec ?? this.rng.int(2, 8)) * 1000);
				if (this.rng.chance(0.25)) {
					this.resizeRandom();
					await this.ctl.sleep(this.rng.int(2, 5) * 1000);
				}
				// Driving check: nothing ended the turn while the dialog was up.
				if (
					this.count("Stop") > stops ||
					this.countRollout("turn_aborted") > aborts
				) {
					throw new Error("the turn ended while an approval was open");
				}
				const result = await this.answer(how?.answer ?? "yes");
				if (result === "aborted") return { approvals, ended: "aborted" };
				continue;
			}
			if (this.count("Stop") > stops) return { approvals, ended: "stop" };
			if (this.countRollout("turn_aborted") > aborts) {
				return { approvals, ended: "aborted" };
			}
			return { approvals, ended: "error" };
		}
	}

	private resizeRandom(): void {
		const cols = this.rng.int(70, 170);
		const rows = this.rng.int(20, 50);
		this.ctl.resize(cols, rows);
		this.step("resize", { cols, rows });
	}

	private async idle(seconds: number): Promise<void> {
		// PHINGOO_BENCH_FAST shortens idle stretches while developing.
		const ms = process.env.PHINGOO_BENCH_FAST ? 1500 : seconds * 1000;
		const deadline = Date.now() + ms;
		while (Date.now() < deadline) {
			const abort = this.abortReason();
			if (abort) throw new Error(abort);
			await this.ctl.sleep(Math.min(500, deadline - Date.now()));
		}
	}

	private prompt(act: RealAct): string {
		const { repo } = this.plan;
		const r = this.rng;
		switch (act.kind) {
			case "text":
				return r.pick([
					"Without running anything: in one sentence, what is a git worktree?",
					"No tools: name two common causes of an off-by-one error, one line each.",
					"Do not run commands. In two sentences, when is a rebase better than a merge?",
					"Answer from memory, no tools: what does `set -e` do in bash? One sentence.",
					"No commands please. Give me a three-item checklist for reviewing a small bug fix.",
				]);
			case "command":
				return r.pick([
					"Run `ls` and tell me how many entries there are. One line.",
					"Run `git log --oneline | head -3` and repeat the newest subject. One line.",
					"Run `wc -l README.md` and tell me the number. One line.",
					`Run \`cat ${repo.bugFile}\` and say in one sentence what it does.`,
				]);
			case "multi-tool":
				return r.pick([
					`Run these as three separate commands: \`ls\`, \`git status --short\`, \`${repo.testCommand}\`. Then one line on what you saw.`,
					`One command at a time: \`cat README.md\`, \`cat ${repo.bugFile}\`, \`git log --oneline | head -2\`. Then a one-line summary.`,
					`Separately run \`pwd\`, \`ls -la\`, \`wc -l ${repo.bugFile}\` and \`git branch\`. Reply with one line.`,
				]);
			case "long-command": {
				const n = r.int(8, 18);
				return `Run exactly this one command and wait for it: \`for i in $(seq 1 ${n}); do echo step $i; sleep 2; done\`. Then reply "finished".`;
			}
			case "approve-command":
				return r.pick([
					"Run `touch bench-marker.txt` in this directory (ask me for approval if the sandbox blocks it). Then reply done.",
					"Run `mkdir -p tmp-out && date > tmp-out/stamp.txt` (request approval if needed). Reply done.",
					'Run `git commit --allow-empty -m "bench checkpoint"` (request approval if the sandbox blocks it). Reply with the short hash.',
					"Run `echo checked >> NOTES.txt` (ask for approval if needed), then reply done.",
				]);
			case "approve-patch":
				return r.pick([
					"Using apply_patch, add a line `Reviewed.` at the end of README.md. Nothing else.",
					"With apply_patch, create NOTES.md containing the single line `todo: tidy up`. Nothing else.",
					`Use apply_patch to add a one-line comment at the top of ${repo.bugFile} saying it is under review. Do not change code.`,
				]);
			case "fix-tests":
				return `\`${repo.testCommand}\` fails. Find the bug in ${repo.bugFile}, fix it, and run the test again. Keep it short.`;
			case "interrupt": {
				return "Run exactly this one command and wait for it: `sleep 90; echo finished`.";
			}
			case "prompt-fails":
				return r.pick(["Say hello.", "What is in this repository?"]);
			case "idle":
				return "";
		}
	}

	private async act(act: RealAct, index: number): Promise<void> {
		this.step("act", { index, act });
		const r = this.rng;
		if (act.kind === "idle") {
			if (act.variant === "draft") {
				// A half-typed message: the agent's state does not change.
				await this.type(
					r.pick([
						"next, could you look at the",
						"also rename the helper so that",
						"hold on, before you",
					]),
					r.int(40, 120),
				);
				await this.idle(act.seconds);
				// Clear it (Ctrl+U would also do; backspaces are plain).
				for (let i = 0; i < 40; i++) this.ctl.send("\u007f");
				await this.ctl.sleep(600);
			} else if (act.variant === "slash-menu") {
				await this.idle(act.seconds / 2);
				await this.type("/", 0);
				await this.ctl.sleep(r.int(2, 6) * 1000);
				await this.dumpScreen("slash-popup");
				await this.type("mo", 120);
				await this.ctl.sleep(1500);
				this.ctl.send("\r");
				await this.ctl.sleep(r.int(3, 9) * 1000);
				await this.dumpScreen("model-picker");
				this.ctl.send(ESC);
				await this.ctl.sleep(1500);
				// Where "/mo" opened no picker (0.160.0) it is still in the
				// composer: clear it. No-ops on an empty composer.
				for (let i = 0; i < 6; i++) this.ctl.send("\u007f");
				await this.ctl.sleep(600);
				await this.idle(act.seconds / 2);
			} else if (act.variant === "resize") {
				await this.idle(act.seconds / 3);
				this.resizeRandom();
				await this.idle(act.seconds / 3);
				this.resizeRandom();
				await this.idle(act.seconds / 3);
			} else {
				await this.idle(act.seconds);
			}
			await this.dumpScreen(`idle-${act.variant}`);
			return;
		}

		await this.submit(this.prompt(act));
		if (act.kind === "prompt-fails") {
			const result = await this.runTurn(null, 90000);
			await this.ctl.sleep(1500);
			await this.dumpScreen(`prompt-fails ${result.ended}`);
			if (result.ended !== "error") {
				throw new Error(`a broken-model turn ended with ${result.ended}`);
			}
			return;
		}
		if (act.kind === "interrupt") {
			// Wait for the command to really run, then Esc.
			const begun = this.count("PreToolUse");
			await this.until(
				"waiting for the long command to start",
				() => this.count("PreToolUse") > begun,
				60000,
			);
			await this.ctl.sleep(act.afterSec * 1000);
			await this.dumpScreen("before-interrupt");
			if (this.count("Stop") > 0 && this.hooks.at(-1)?.name === "Stop") {
				throw new Error("the turn ended before the interrupt");
			}
			const before = this.countRollout("turn_aborted");
			this.ctl.send(ESC);
			this.label("done", "driver.pressed-esc-interrupt");
			await this.until(
				"waiting for turn_aborted after Esc",
				() => this.countRollout("turn_aborted") > before,
				10000,
			);
			await this.ctl.sleep(1500);
			await this.dumpScreen("interrupted");
			return;
		}
		if (act.kind === "long-command" && act.resize) {
			await this.ctl.sleep(r.int(5, 9) * 1000);
			this.resizeRandom();
			await this.ctl.sleep(r.int(3, 6) * 1000);
			await this.dumpScreen("long-command-resized");
		}
		const first =
			act.kind === "approve-command" || act.kind === "approve-patch"
				? { answer: act.answer, waitSec: act.waitSec }
				: null;
		const result = await this.runTurn(first);
		this.step("turn", { index, kind: act.kind, ...result });
		if (result.ended === "error") {
			// Not planned, but real: the API refused or dropped the request
			// and the rollout says so. The `failed` label stands until the
			// next prompt. Anything about limits ends the whole run.
			const error = this.lastError;
			if (!error) {
				throw new Error(
					"the turn ended without a Stop hook and without an error",
				);
			}
			if (
				/usage|rate.?limit|quota|credit/i.test(`${error.message} ${error.info}`)
			) {
				throw new Error(`rate limit or usage limit: ${error.message}`);
			}
			this.step("turn-failed", { index, kind: act.kind, ...error });
			this.notes.push(`unplanned API error: ${error.info}`);
			await this.ctl.sleep(r.int(5, 20) * 1000);
			return;
		}
		await this.ctl.sleep(800);
		await this.dumpScreen(`${act.kind} ${result.ended} a=${result.approvals}`);
	}

	async run(): Promise<void> {
		this.poller = setInterval(() => this.poll(), 40);
		const { ctl, plan, rng } = this;
		try {
			if (plan.trustDialog) {
				// Forced through config (the repo is not in `[projects]`): the
				// STATE is known, the label is emitted once it has painted.
				await ctl.waitFor(
					/Trust this folder\?|Do you trust the contents of this directory\?/,
					30000,
				);
				this.label("waiting", "driver.forced-trust-dialog");
				await this.dumpScreen("trust");
				await this.idle(rng.int(3, 20));
				ctl.send("\r");
				this.label("done", "driver.answered-startup-dialog");
			}
			// Driving only (never a label): the banner and the composer.
			await ctl.waitFor(/OpenAI Codex \(v[\s\S]*\n› /, 60000);
			await ctl.sleep(2500);
			await this.dumpScreen("boot");
			for (const [i, act] of plan.acts.entries()) {
				await this.act(act, i);
				await ctl.sleep(rng.int(1, 4) * 1000);
			}
			if (plan.exitCleanly) {
				await this.type("/quit", 50);
				await ctl.sleep(600);
				ctl.send("\r");
				for (let i = 0; i < 80 && !ctl.exited; i++) await ctl.sleep(100);
				await ctl.sleep(1500);
			}
		} catch (err) {
			await this.dumpScreen(`driver-error ${String(err).split("\n")[0]}`);
			throw err;
		} finally {
			if (this.poller) clearInterval(this.poller);
			this.poll();
			if (!ctl.exited) this.label("unknown", "driver.end");
		}
	}
}

function appendTranscript(
	eventsFile: string,
	ts: number,
	name: string,
	data: unknown,
): void {
	const event: SessionEvent = { ts, kind: "transcript", name, data };
	appendFileSync(eventsFile, `${JSON.stringify(event)}\n`);
}
