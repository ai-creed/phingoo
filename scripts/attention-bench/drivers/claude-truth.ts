// Ground truth for recorded Claude Code sessions.
//
// The true run state is derived ONLY from (a) Claude Code's own hook events,
// which the session's hook command appends to events.jsonl, and (b) the keys
// the driver itself pressed. It never consults the screen adapter. This class
// tails events.jsonl, keeps the small state machine below and writes `label`
// events (see scripts/attention-bench/README.md) the moment the truth changes.
//
//   hook SessionStart(startup|resume)        -> done     (the prompt is up)
//   hook UserPromptSubmit                    -> working  (the Enter was taken)
//   hook PermissionRequest                   -> waiting  (dialog raised)
//   driver answered the dialog "yes"         -> working
//   driver pressed Esc on dialog / mid-turn  -> done     (Claude fires no hook for this)
//   hook PostToolUse(AskUserQuestion)        -> working  (the question form was submitted)
//   hook Stop                                -> done
//   hook StopFailure                         -> failed
//   hook PreCompact / PostCompact (manual)   -> working / done
//
// Labels the driver sets from its own keys are cross-checked against later
// hooks: a turn that keeps emitting PreToolUse/Stop after the driver said it
// was interrupted is a `violation`, and the driver discards the session.
import { closeSync, openSync, readSync, statSync } from "node:fs";
import type { AgentRunState } from "../../../shared/models/agent-run-state.js";

export type HookEvent = {
	ts: number;
	name: string;
	data: Record<string, unknown>;
};

type Emit = (name: string, data?: unknown) => void;

export class ClaudeTruth {
	state: AgentRunState = "unknown";
	/** Tool names of permission dialogs raised and not yet answered. */
	pending: string[] = [];
	/** All hook events seen so far, in file order. */
	readonly hooks: HookEvent[] = [];
	violation: string | null = null;

	private offset = 0;
	private carry = "";
	private timer: ReturnType<typeof setInterval> | null = null;
	/** A turn is running as far as hooks and keys say. */
	private turnActive = false;
	private endedByKeyAt: number | null = null;
	private sessionStarted = false;
	/**
	 * Set for sessions launched from a shell: the CLI's own exit is then not
	 * the recorder's exit event, so SessionEnd labels it.
	 */
	labelSessionEnd = false;
	/** Prompts submitted (hook) whose turn has not reported Stop yet. */
	private openPrompts = 0;
	private lastHookAt = 0;

	constructor(
		private readonly eventsFile: string,
		private readonly emit: Emit,
	) {}

	start(): void {
		this.timer = setInterval(() => this.poll(), 20);
	}

	stop(): void {
		if (this.timer) clearInterval(this.timer);
		this.timer = null;
		this.poll();
	}

	get started(): boolean {
		return this.sessionStarted;
	}

	count(name: string): number {
		let n = 0;
		for (const h of this.hooks) if (h.name === name) n++;
		return n;
	}

	label(state: AgentRunState, basis: string, extra?: Record<string, unknown>) {
		this.state = state;
		this.emit("label", { state, basis, ...extra });
	}

	// --- driver keys -------------------------------------------------------

	/** The driver accepted the dialog on screen (Enter on a "Yes" option). */
	answeredYes(): void {
		const tool = this.pending.shift() ?? null;
		if (this.pending.length > 0) {
			// The next queued dialog replaces the answered one at once.
			this.label("waiting", "hook.PermissionRequest.queued", {
				tool: this.pending[0],
			});
		} else {
			this.label("working", "driver.answered-permission", { tool });
		}
	}

	/**
	 * A prompt typed ahead was still queued when a Stop arrived, and no hook
	 * has fired since: Claude folded it into the finished turn. Only then may
	 * the driver settle the `unknown` gap to `done`.
	 */
	settleQuietStop(quietMs: number): boolean {
		if (this.state !== "unknown" || this.turnActive) return false;
		if (Date.now() - this.lastHookAt < quietMs) return false;
		this.openPrompts = 0;
		this.label("done", "hook.Stop.then-quiet", { quietMs });
		return true;
	}

	/** The driver pressed Esc: on a dialog (reject) or mid-turn (interrupt). */
	endedByKey(basis: string): void {
		this.pending = [];
		this.openPrompts = 0;
		this.turnActive = false;
		this.endedByKeyAt = Date.now();
		this.label("done", basis);
	}

	// --- hook tail ---------------------------------------------------------

	poll(): void {
		let size: number;
		try {
			size = statSync(this.eventsFile).size;
		} catch {
			return;
		}
		if (size <= this.offset) return;
		const fd = openSync(this.eventsFile, "r");
		try {
			const buf = Buffer.alloc(size - this.offset);
			const read = readSync(fd, buf, 0, buf.length, this.offset);
			this.offset += read;
			this.carry += buf.subarray(0, read).toString("utf8");
		} finally {
			closeSync(fd);
		}
		const lines = this.carry.split("\n");
		this.carry = lines.pop() ?? "";
		for (const line of lines) {
			if (line.trim() === "") continue;
			let event: { ts?: number; kind?: string; name?: string; data?: unknown };
			try {
				event = JSON.parse(line);
			} catch {
				continue;
			}
			if (event.kind !== "hook" || typeof event.name !== "string") continue;
			const hook: HookEvent = {
				ts: typeof event.ts === "number" ? event.ts : Date.now(),
				name: event.name,
				data: (event.data ?? {}) as Record<string, unknown>,
			};
			this.hooks.push(hook);
			this.onHook(hook);
		}
	}

	private onHook(hook: HookEvent): void {
		const d = hook.data;
		if (hook.name !== "SubagentStop" && hook.name !== "Notification") {
			this.lastHookAt = Date.now();
		}
		const basis = `hook.${hook.name}`;
		switch (hook.name) {
			case "SessionStart": {
				const source = String(d.source ?? "");
				if (source === "startup" || source === "resume") {
					this.sessionStarted = true;
					if (!this.turnActive) this.label("done", basis, { source });
				}
				return;
			}
			case "UserPromptSubmit":
				this.openPrompts++;
				this.turnActive = true;
				this.endedByKeyAt = null;
				if (this.state !== "working" && this.pending.length === 0) {
					this.label("working", basis);
				}
				return;
			case "PermissionRequest":
				this.checkStillEnded(hook);
				this.pending.push(String(d.tool_name ?? "unknown"));
				if (this.state !== "waiting") {
					this.label("waiting", basis, { tool: this.pending[0] });
				}
				return;
			case "Elicitation":
				this.pending.push("Elicitation");
				if (this.state !== "waiting") this.label("waiting", basis);
				return;
			case "PreToolUse":
				this.checkStillEnded(hook);
				if (this.turnActive && this.pending.length === 0) {
					if (this.state !== "working") this.label("working", basis);
				}
				return;
			case "PostToolUse":
			case "PostToolUseFailure":
				if (
					d.tool_name === "AskUserQuestion" ||
					d.tool_name === "ExitPlanMode"
				) {
					// The form/plan dialog closed with an answer. For a question
					// form this hook, not a key, is the moment it was submitted.
					const i = this.pending.indexOf(String(d.tool_name));
					if (i >= 0) this.pending.splice(i, 1);
				}
				if (this.turnActive && this.pending.length === 0) {
					if (this.state !== "working") {
						this.label("working", basis, { tool: d.tool_name });
					}
				}
				return;
			case "Stop":
				this.checkStillEnded(hook);
				this.turnActive = false;
				this.pending = [];
				this.openPrompts = Math.max(0, this.openPrompts - 1);
				if (
					Array.isArray(d.background_tasks) &&
					d.background_tasks.length > 0
				) {
					// The turn "stopped" with a background agent or command still
					// running; Claude resumes by itself when it finishes. Neither
					// `done` nor `working` is honest here. Later tool hooks and
					// the final Stop (no background tasks) label it again.
					this.turnActive = true;
					this.label("unknown", "hook.Stop.background-tasks-running");
				} else if (this.openPrompts > 0) {
					// A prompt typed ahead is still queued: Claude either starts
					// it now (another Stop follows) or already folded it into
					// this turn. Hooks cannot tell yet, so say so.
					this.label("unknown", "hook.Stop.prompt-still-queued");
				} else {
					this.label("done", basis);
				}
				return;
			case "StopFailure":
				this.turnActive = false;
				this.pending = [];
				this.openPrompts = 0;
				this.label("failed", basis, { error: d.error ?? null });
				return;
			case "PreCompact":
				if (d.trigger === "manual") {
					this.turnActive = true;
					this.label("working", basis);
				}
				return;
			case "PostCompact":
				if (d.trigger === "manual") {
					this.turnActive = false;
					this.label("done", basis);
				}
				return;
			case "SessionEnd":
				// The CLI quit (not /clear): a clean exit is `done`, exactly
				// as the recorder's exit event with code 0 would say.
				if (this.labelSessionEnd && d.reason !== "clear") {
					this.turnActive = false;
					this.pending = [];
					this.label("done", basis, { reason: d.reason ?? null });
				}
				return;
			default:
				// Notification, SubagentStop (prompt suggestions), SessionEnd,
				// PostToolBatch, ...: evidence only, never a label by itself.
				return;
		}
	}

	/**
	 * After the driver ended a turn with Esc, Claude must not keep working. A
	 * hook that shows it did (later than a short grace for in-flight events)
	 * proves the driver's `done` label wrong.
	 */
	private checkStillEnded(hook: HookEvent): void {
		if (this.endedByKeyAt === null) return;
		if (hook.ts - this.endedByKeyAt > 700) {
			this.violation = `${hook.name} ${hook.ts - this.endedByKeyAt} ms after the driver ended the turn by key`;
		}
	}
}
