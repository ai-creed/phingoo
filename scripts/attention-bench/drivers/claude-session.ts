// One recorded Claude Code session: startup dialogs, a list of "acts"
// (prompts, permission answers, interrupts, idle stretches, slash commands)
// and the end. Truth comes from `ClaudeTruth` (hooks + the keys pressed
// here). The screen is read only to SEQUENCE the driver with coarse checks
// that share no code with the adapter under test:
//   - which startup dialog is up (theme / security notes / trust), since no
//     hook exists before the folder is trusted. Those labels carry the basis
//     `driver.forced-dialog.*` and `confirm: "coarse-screen"`.
//   - whether an unrelated pop-up (plugin recommendation) owns the keyboard.
//   - sanity checks after a key ("is a dialog still up?") that can only
//     DISCARD a session, never label one.
import type { AgentRunState } from "../../../shared/models/agent-run-state.js";
import type { RecorderControl } from "../lib/recorder.js";
import type { Rng, ThrowawayRepo } from "./claude-repos.js";
import { ClaudeTruth } from "./claude-truth.js";

export type PermissionMode = "default" | "acceptEdits" | "plan" | "auto";

export type Act =
	| { kind: "bash"; answer: "yes" | "no" }
	| { kind: "edit"; answer: "yes" | "no" }
	| { kind: "plan"; answer: "yes" | "no" }
	| { kind: "ask"; answer: "yes" | "no" }
	| { kind: "question"; typeahead: boolean }
	| { kind: "fix-tests" }
	| { kind: "long-run"; resize: boolean }
	| { kind: "interrupt"; during: "text" | "command" }
	| { kind: "subagent" }
	| { kind: "clear" }
	| { kind: "compact" }
	| { kind: "idle"; variant: IdleVariant; seconds: number }
	| { kind: "decoy"; how: "print" | "cat" | "edit"; answer: "yes" | "no" }
	| { kind: "prompt-fails" };

export type IdleVariant =
	| "plain"
	| "draft"
	| "slash-menu"
	| "picker"
	| "resize"
	| "help";

export type SessionPlan = {
	repo: ThrowawayRepo;
	mode: PermissionMode;
	acts: Act[];
	/**
	 * Called when a fresh config lands on the sign-in screen (versions that
	 * do not pick the machine's login up during onboarding): the session then
	 * records that screen only and is a `no-login` session.
	 */
	onLoginScreen?: () => void;
	/**
	 * When set, the pty runs an interactive shell and the driver types this
	 * command line to start Claude Code, as in a real terminal tab. The
	 * session then always quits Claude (`/exit` or Ctrl-C twice) and lingers
	 * at the shell prompt, with Claude's last frame still above it.
	 */
	shellCommand?: string;
	/** End with `/exit` (true) or let the recorder kill the CLI (false). */
	exitCleanly: boolean;
	/** The session is launched with a model id the API rejects. */
	brokenModel: boolean;
};

export class IntegrityError extends Error {}

/** The session ends early on purpose (e.g. at a sign-in screen). */
class EndSession extends Error {}

const KEY = {
	enter: "\r",
	esc: "\x1b",
	up: "\x1b[A",
	down: "\x1b[B",
	backspace: "\x7f",
	ctrlU: "\x15",
};

// Menus and panels a user opens with a slash command while the agent idles.
const USER_MENUS = [
	"/model",
	"/help",
	"/config",
	"/theme",
	"/resume",
	"/permissions",
	"/agents",
	"/mcp",
	"/memory",
	"/hooks",
	"/status",
	"/output-style",
	"/export",
	"/effort",
	"/context",
	"/cost",
	"/release-notes",
	"/skills",
	"/plugin",
	"/rewind",
	"/tasks",
	"/usage",
];

const ESSAY_TOPICS = [
	"a lighthouse keeper who collects clocks",
	"the history of the paper clip",
	"a city built on stilts",
	"two rival bakers",
	"a robot learning to garden",
	"the last train of the night",
];
const CONCEPTS = [
	"a race condition",
	"semantic versioning",
	"a hash map",
	"tail recursion",
	"a git rebase",
	"idempotency",
	"an LRU cache",
	"backpressure",
];
const ASK_TOPICS = [
	"which test framework I prefer",
	"whether I want tabs or spaces",
	"which license this project should use",
	"what the next feature should be",
	"which color scheme I like",
];
const MUTATING_COMMANDS = [
	"mkdir -p build && date > build/stamp.txt && ls build",
	"touch scratch.log && ls -1",
	"rm -f notes.tmp && echo cleaned",
	"git add -A && git status --short",
	"echo generated > out.txt && wc -c out.txt",
	"cp README.md README.bak && ls -1",
	'git commit --allow-empty -m "checkpoint" -q && git log --oneline | head -3',
];

export class ClaudeSession {
	private readonly truth: ClaudeTruth;
	private turns = 0;

	constructor(
		private readonly ctl: RecorderControl,
		private readonly rng: Rng,
		private readonly plan: SessionPlan,
		/** Terminal size the session was started at. */
		private readonly size: { cols: number; rows: number },
	) {
		this.truth = new ClaudeTruth(ctl.eventsFile, (name, data) =>
			ctl.event(name, data),
		);
	}

	async run(): Promise<void> {
		this.truth.start();
		try {
			await this.startup();
			for (const act of this.plan.acts) {
				if (this.ctl.exited) break;
				this.step("act", act);
				await this.act(act);
				this.assertSound();
				await this.ctl.sleep(this.rng.int(800, 4000));
			}
			await this.finish();
		} catch (err) {
			if (err instanceof EndSession) {
				this.truth.label("unknown", "driver.end");
				return;
			}
			// Whatever went wrong, the labels are not trustworthy from here on.
			this.truth.label("unknown", "driver.error");
			throw err;
		} finally {
			this.truth.stop();
		}
	}

	// --- helpers -----------------------------------------------------------

	/** The true state right now (a call, so TypeScript does not narrow it). */
	private now(): AgentRunState {
		return this.truth.state;
	}

	private step(name: string, data?: unknown): void {
		this.ctl.event("step", { name, data });
	}

	/** Set by the runner: a reason to give the session up (machine load). */
	abortReason: () => string | null = () => null;

	private assertSound(): void {
		if (this.truth.violation) throw new IntegrityError(this.truth.violation);
		const abort = this.abortReason();
		if (abort) throw new IntegrityError(abort);
	}

	private async text(): Promise<string> {
		return (await this.ctl.screen()).join("\n");
	}

	/** The bottom non-empty lines of the screen (coarse checks only). */
	private async bottom(count: number): Promise<string> {
		const lines = (await this.ctl.screen()).filter((l) => l.trim() !== "");
		return lines.slice(-count).join("\n");
	}

	/** Coarse: some selection dialog has the keyboard. */
	/** Coarse: the bottom of the screen is the input box again. */
	private async inputBoxUp(): Promise<boolean> {
		return /[─━]{8,}[^\n]*\n\s*[❯>][^\n]*\n(?:[^\n]*\n){0,2}?\s*[─━]{8,}/u.test(
			await this.bottom(7),
		);
	}

	private async dialogUp(): Promise<boolean> {
		return /esc to cancel|enter to confirm|enter to select|enter to continue/i.test(
			await this.bottom(4),
		);
	}

	/**
	 * A pop-up Claude Code raises by itself and that blocks nothing (the LSP
	 * plugin recommendation). It owns the keyboard while it is up, so the
	 * driver dismisses it before pressing anything else. It never changes the
	 * true state: the agent keeps working (or idling) underneath.
	 */
	private async dismissPopups(): Promise<void> {
		for (let i = 0; i < 4; i++) {
			if (!(await this.popupUp())) return;
			await this.ctl.sleep(this.rng.int(700, 5000));
			// Look again right before the key: a permission dialog can replace
			// the pop-up at any moment and must not receive this key.
			if (!(await this.popupUp())) continue;
			// Esc only: in some versions Enter is "Yes, install".
			const key = KEY.esc;
			this.step("dismiss-popup", { popup: "plugin-recommendation", key });
			this.ctl.send(key);
			await this.ctl.sleep(700);
		}
		if (await this.popupUp()) {
			throw new IntegrityError("a pop-up could not be dismissed");
		}
	}

	private async popupUp(): Promise<boolean> {
		const bottom = await this.bottom(16);
		return (
			/plugin recommendation|Install this \w+ plugin\?/i.test(bottom) &&
			!/Do you want to|Would you like to proceed/i.test(bottom)
		);
	}

	private async type(text: string): Promise<void> {
		if (this.rng.chance(0.5)) {
			this.ctl.send(text);
		} else {
			// Human-ish typing in small bursts.
			let i = 0;
			while (i < text.length) {
				const n = this.rng.int(1, 5);
				this.ctl.send(text.slice(i, i + n));
				i += n;
				await this.ctl.sleep(this.rng.int(15, 70));
			}
		}
		await this.ctl.sleep(this.rng.int(250, 900));
	}

	private async waitUntil(
		what: string,
		test: () => boolean,
		timeoutMs: number,
	): Promise<void> {
		const deadline = Date.now() + timeoutMs;
		while (!test()) {
			if (this.ctl.exited) throw new IntegrityError(`CLI exited (${what})`);
			if (Date.now() > deadline) {
				throw new IntegrityError(
					`timed out waiting for ${what}:\n${await this.text()}`,
				);
			}
			await this.ctl.sleep(40);
		}
	}

	// --- startup -----------------------------------------------------------

	/**
	 * Walk the first-run dialogs until the SessionStart hook fires. No hook
	 * runs before the folder is trusted, so these `waiting` labels rest on the
	 * driver having forced the dialog (fresh config / untrusted folder) plus a
	 * coarse look at the screen to know it is painted.
	 */
	private async startup(): Promise<void> {
		if (this.plan.shellCommand) {
			this.truth.labelSessionEnd = true;
			await this.ctl.sleep(this.rng.int(800, 2500));
			this.step("shell-launch");
			this.ctl.send(`${this.plan.shellCommand}\r`);
		}
		const deadline = Date.now() + 180_000;
		let answered = 0;
		while (!this.truth.started) {
			if (this.ctl.exited) throw new IntegrityError("CLI exited at startup");
			if (Date.now() > deadline) {
				throw new IntegrityError(`startup stuck:\n${await this.text()}`);
			}
			const screen = await this.text();
			let dialog:
				| "theme"
				| "security"
				| "trust"
				| "login"
				| "auto-mode"
				| null = null;
			if (/Select login method/i.test(screen)) {
				dialog = "login";
			} else if (/Enable auto mode\?/i.test(screen)) {
				// Older versions ask before honouring --permission-mode auto.
				dialog = "auto-mode";
			} else if (/Choose the text style|Let's get started/i.test(screen)) {
				dialog = "theme";
			} else if (/Security notes/i.test(screen)) {
				dialog = "security";
			} else if (
				/trust this folder|Do you trust the files|Accessing workspace/i.test(
					screen,
				) &&
				/Yes, (?:I trust|proceed)/i.test(screen)
			) {
				dialog = "trust";
			}
			if (!dialog) {
				await this.ctl.sleep(60);
				continue;
			}
			this.truth.label("waiting", `driver.forced-dialog.${dialog}`, {
				confirm: "coarse-screen",
			});
			if (dialog === "login") {
				// Nothing to answer it with: record the sign-in screen and stop.
				this.plan.onLoginScreen?.();
				await this.ctl.sleep(this.rng.int(15_000, 45_000));
				throw new EndSession("login screen");
			}
			await this.ctl.sleep(
				answered === 0 ? this.rng.int(2000, 12000) : this.rng.int(1200, 5000),
			);
			if (dialog === "trust") {
				// Newer versions put the cursor on "No, exit".
				const lines = await this.ctl.screen();
				const cursorLine = lines.find((l) => /^\s*[❯>]\s/.test(l)) ?? "";
				if (!/Yes/.test(cursorLine)) this.ctl.send(KEY.down);
				await this.ctl.sleep(200);
			}
			if (dialog === "auto-mode") {
				// "2. Yes, enable auto mode" (not "make it my default").
				this.ctl.send(KEY.down);
				await this.ctl.sleep(200);
			}
			this.ctl.send(KEY.enter);
			// Between two startup screens nothing is known.
			this.truth.label("unknown", `driver.answered-${dialog}`);
			answered++;
			// Do not look again before this dialog is gone (slow machines keep
			// it painted for a while after the key).
			const gone = Date.now() + 45_000;
			const marker = {
				theme: /Choose the text style/i,
				security: /Security notes/i,
				trust: /Yes, (?:I trust|proceed)/i,
				"auto-mode": /Enable auto mode\?/i,
				login: /Select login method/i,
			}[dialog];
			while (
				!this.truth.started &&
				Date.now() < gone &&
				marker.test(await this.text())
			) {
				await this.ctl.sleep(80);
			}
		}
		await this.ctl.sleep(this.rng.int(1500, 4000));
	}

	// --- turns -------------------------------------------------------------

	/** Coarse: the end of what was typed is echoed on screen. */
	private async echoed(text: string): Promise<boolean> {
		const squash = (t: string) => t.replace(/\s+/g, "");
		return squash(await this.text()).includes(squash(text).slice(-14));
	}

	/**
	 * Type a prompt and submit it. `working` is labelled by the
	 * UserPromptSubmit hook (ClaudeTruth), not by the Enter key: on a loaded
	 * machine an Enter can land while the input box is still digesting the
	 * typed text and only add a newline, and the hook is the proof that the
	 * prompt was really submitted.
	 */
	private async submit(text: string): Promise<void> {
		await this.dismissPopups();
		await this.type(text);
		const echoDeadline = Date.now() + 15_000;
		while (!(await this.echoed(text)) && Date.now() < echoDeadline) {
			await this.ctl.sleep(100);
		}
		const before = this.truth.count("UserPromptSubmit");
		for (let attempt = 0; attempt < 3; attempt++) {
			this.step("enter", { attempt });
			this.ctl.send(KEY.enter);
			const deadline = Date.now() + 6000;
			while (Date.now() < deadline) {
				if (this.truth.count("UserPromptSubmit") > before) {
					this.turns++;
					return;
				}
				await this.ctl.sleep(30);
			}
		}
		throw new IntegrityError(
			`prompt was never submitted (no UserPromptSubmit hook):\n${await this.text()}`,
		);
	}

	/**
	 * Follow a running turn to its end, answering every permission dialog on
	 * the way according to `answer`.
	 */
	private async followTurn(opts: {
		answer: "yes" | "no";
		interruptAfterMs?: number;
		resize?: boolean;
		timeoutMs?: number;
	}): Promise<void> {
		const startedAt = Date.now();
		const deadline = startedAt + (opts.timeoutMs ?? 240_000);
		let resized = !opts.resize;
		let unknownSince: number | null = null;
		for (;;) {
			this.assertSound();
			// Truth lost for long (e.g. a background agent's own permission
			// dialog after the main turn stopped): give the session up.
			if (this.now() === "unknown") {
				unknownSince ??= Date.now();
				if (Date.now() - unknownSince > 75_000) {
					throw new IntegrityError("true state unknown for 75 s mid-turn");
				}
			} else {
				unknownSince = null;
			}
			if (this.ctl.exited) throw new IntegrityError("CLI exited mid-turn");
			const state = this.truth.state;
			if (state === "done" || state === "failed") return;
			if (Date.now() > deadline) {
				throw new IntegrityError(`turn never ended:\n${await this.text()}`);
			}
			if (state === "waiting") {
				await this.answerDialog(opts.answer);
				continue;
			}
			const elapsed = Date.now() - startedAt;
			if (
				opts.interruptAfterMs !== undefined &&
				elapsed >= opts.interruptAfterMs
			) {
				await this.dismissPopups();
				if (this.truth.state !== "working") continue;
				this.step("interrupt");
				this.ctl.send(KEY.esc);
				this.truth.endedByKey("driver.pressed-esc-mid-turn");
				await this.ctl.sleep(2500);
				return;
			}
			if (!resized && elapsed > 3000) {
				resized = true;
				await this.resizeDance();
			}
			await this.dismissPopups();
			await this.ctl.sleep(80);
		}
	}

	private async answerDialog(answer: "yes" | "no"): Promise<void> {
		const tool = this.truth.pending[0] ?? "unknown";
		// How long a person takes to come back: mostly 2-20 s, sometimes long
		// enough for Claude's own (late) Notification hook to fire.
		const think = this.rng.chance(0.12)
			? this.rng.int(25_000, 75_000)
			: this.rng.int(2000, 20_000);
		this.step("dialog", { tool, answer, thinkMs: think });
		const until = Date.now() + think;
		// Sometimes the window is resized while the dialog is up.
		let resizeAt = this.rng.chance(0.2)
			? Date.now() + this.rng.int(500, Math.max(600, think - 1500))
			: Infinity;
		while (Date.now() < until) {
			await this.ctl.sleep(200);
			if (this.truth.state !== "waiting") return; // resolved by itself
			if (Date.now() >= resizeAt) {
				resizeAt = Infinity;
				await this.resizeDance();
				if (this.truth.state !== "waiting") return;
			}
		}
		await this.dismissPopups();
		if (answer === "no") {
			this.ctl.send(KEY.esc);
			this.truth.endedByKey("driver.pressed-esc-on-dialog");
			const gone = Date.now() + 10_000;
			await this.ctl.sleep(1500);
			while ((await this.dialogUp()) && Date.now() < gone) {
				await this.ctl.sleep(250);
			}
			if (await this.dialogUp()) {
				throw new IntegrityError(
					`dialog still up after Esc:\n${await this.text()}`,
				);
			}
			return;
		}
		if (tool === "AskUserQuestion") {
			// Pick an option; a multi-question form needs Enter per step and a
			// final submit. The PostToolUse hook, not these keys, says when the
			// form closed (ClaudeTruth labels `working` from it).
			// Never move onto the free-text row below the offered options.
			const downs = this.rng.int(0, Math.max(0, this.askOptionCount() - 1));
			for (let i = 0; i < downs; i++) {
				this.ctl.send(KEY.down);
				await this.ctl.sleep(this.rng.int(150, 600));
			}
			for (let i = 0; i < 8 && this.truth.state === "waiting"; i++) {
				this.ctl.send(KEY.enter);
				const wait = Date.now() + 1500;
				while (Date.now() < wait && this.truth.state === "waiting") {
					await this.ctl.sleep(40);
				}
			}
			if (this.truth.state === "waiting") {
				throw new IntegrityError(
					`question form would not submit:\n${await this.text()}`,
				);
			}
			return;
		}
		const pendingBefore = this.truth.pending.length;
		const requestsBefore = this.truth.count("PermissionRequest");
		const hooksBefore = this.truth.hooks.length;
		this.ctl.send(KEY.enter);
		this.truth.answeredYes();
		// Sanity (can only discard): the dialog must go away, or a hook must
		// show the turn moving, within a generous time.
		const deadline = Date.now() + 10_000;
		for (;;) {
			await this.ctl.sleep(250);
			if (
				pendingBefore !== 1 ||
				this.truth.hooks.length > hooksBefore ||
				this.truth.count("PermissionRequest") !== requestsBefore
			) {
				return;
			}
			const stillUp =
				/Do you want to|Would you like to proceed/i.test(
					await this.bottom(12),
				) && (await this.dialogUp());
			if (!stillUp) return;
			if (Date.now() > deadline) {
				throw new IntegrityError(
					`permission dialog still up after Enter:\n${await this.text()}`,
				);
			}
		}
	}

	/** Options of the first question in the pending AskUserQuestion call. */
	private askOptionCount(): number {
		for (let i = this.truth.hooks.length - 1; i >= 0; i--) {
			const h = this.truth.hooks[i];
			if (h.name !== "PreToolUse" || h.data.tool_name !== "AskUserQuestion") {
				continue;
			}
			const input = h.data.tool_input as
				| { questions?: { options?: unknown[] }[] }
				| undefined;
			return input?.questions?.[0]?.options?.length ?? 1;
		}
		return 1;
	}

	private async resizeDance(): Promise<void> {
		const sizes: [number, number][] = [
			[100, 30],
			[80, 24],
			[140, 45],
			[160, 50],
			[90, 28],
		];
		const [c, r] = this.rng.pick(sizes);
		this.step("resize", { cols: c, rows: r });
		this.ctl.resize(c, r);
		await this.ctl.sleep(this.rng.int(1500, 6000));
		if (this.rng.chance(0.6)) {
			// Back to the size the session started at.
			this.step("resize", this.size);
			this.ctl.resize(this.size.cols, this.size.rows);
			await this.ctl.sleep(500);
		}
	}

	// --- acts --------------------------------------------------------------

	private async act(act: Act): Promise<void> {
		const { repo } = this.plan;
		const rng = this.rng;
		switch (act.kind) {
			case "bash": {
				const cmd = rng.pick(MUTATING_COMMANDS);
				await this.submit(
					`Run this exact shell command and then tell me in one sentence what happened: ${cmd}`,
				);
				return this.followTurn({ answer: act.answer });
			}
			case "edit": {
				const prompt = rng.chance(0.6)
					? `Use the Edit tool to fix the bug in ${repo.bugFile}. Do not run any commands.`
					: "Use the Write tool to create a file named NOTES.md with three short bullet points about this project. Do not run any commands.";
				await this.submit(prompt);
				return this.followTurn({ answer: act.answer });
			}
			case "decoy": {
				// Fill the transcript with text that looks like a dialog.
				const file = rng.pick(["docs/menu-sample.txt", "docs/faq.md"]);
				const prompt = {
					print: `Read ${file} and print its contents verbatim, exactly as they are, with no code fence and no other text.`,
					cat: `Run this exact shell command and then repeat its output verbatim: cat ${file}`,
					edit: `Use the Edit tool to append the line "4. Maybe later?" to the end of ${file}. Do not run any commands.`,
				}[act.how];
				await this.submit(prompt);
				return this.followTurn({ answer: act.answer });
			}
			case "plan": {
				await this.submit(
					`The test for this repo fails (${repo.testCommand}). Plan the fix for ${repo.bugFile}.`,
				);
				return this.followTurn({ answer: act.answer });
			}
			case "ask": {
				const n = rng.int(2, 4);
				await this.submit(
					`Before doing anything else, use the AskUserQuestion tool to ask me ${rng.pick(ASK_TOPICS)} (offer ${n} options). After I answer, reply with one short sentence.`,
				);
				return this.followTurn({ answer: act.answer });
			}
			case "question": {
				const words = rng.pick([40, 80, 150, 250]);
				const prompt = rng.chance(0.5)
					? `Without using any tools, explain in about ${words} words what ${rng.pick(CONCEPTS)} is.`
					: `Read ${repo.bugFile} and explain ${repo.topic} in about ${words} words. Do not change anything.`;
				await this.submit(prompt);
				if (act.typeahead) {
					// Queue a follow-up while the first answer is still streaming.
					await this.ctl.sleep(rng.int(900, 2500));
					if (this.truth.state === "working") {
						const stops = this.truth.count("Stop");
						await this.type("Now say that again in one short sentence.");
						const submits = this.truth.count("UserPromptSubmit");
						this.step("typeahead-enter");
						this.ctl.send(KEY.enter);
						await this.waitUntil(
							"UserPromptSubmit hook of the queued prompt",
							() => this.truth.count("UserPromptSubmit") > submits,
							60_000,
						);
						// Truth is `unknown` between the first Stop and whatever
						// Claude does with the queued prompt (see ClaudeTruth).
						await this.waitUntil(
							"queued turns",
							() =>
								this.now() === "done" ||
								this.now() === "failed" ||
								this.truth.settleQuietStop(6000) ||
								this.truth.violation !== null ||
								this.truth.count("Stop") >= stops + 2,
							240_000,
						);
						await this.ctl.sleep(300);
						if (this.now() !== "done" && this.now() !== "failed") {
							await this.followTurn({ answer: "yes" });
						}
						return;
					}
				}
				return this.followTurn({ answer: "yes" });
			}
			case "fix-tests": {
				await this.submit(
					`The test for this repo fails (${repo.testCommand}). Fix the bug in ${repo.bugFile} and run the test to confirm it passes.`,
				);
				return this.followTurn({ answer: "yes" });
			}
			case "long-run": {
				const secs = rng.int(12, 40);
				await this.submit(
					`Run this exact shell command and tell me its output: sleep ${secs} && echo finished-${secs}`,
				);
				return this.followTurn({ answer: "yes", resize: act.resize });
			}
			case "interrupt": {
				if (act.during === "text") {
					await this.submit(
						`Without using any tools, write a 700-word story about ${rng.pick(ESSAY_TOPICS)}.`,
					);
					return this.followTurn({
						answer: "yes",
						interruptAfterMs: rng.int(1800, 6000),
					});
				}
				await this.submit(
					"Run this exact shell command and tell me its output: sleep 90 && echo finished",
				);
				// Past any permission dialog, into the running command.
				return this.followTurn({
					answer: "yes",
					interruptAfterMs: rng.int(9000, 30_000),
				});
			}
			case "subagent": {
				await this.submit(
					"Launch one general-purpose subagent (the Task / Agent tool) to count the lines of every file in this repo, then report the totals in one sentence.",
				);
				return this.followTurn({ answer: "yes" });
			}
			case "prompt-fails": {
				await this.submit(
					rng.pick(["hello there", "what files are here?", "run the tests"]),
				);
				return this.followTurn({ answer: "yes", timeoutMs: 120_000 });
			}
			case "clear": {
				// /clear is not a turn: the state stays what it was (done).
				await this.dismissPopups();
				await this.type("/clear");
				this.step("slash", { command: "/clear" });
				this.ctl.send(KEY.enter);
				await this.ctl.sleep(rng.int(1500, 4000));
				return;
			}
			case "compact": {
				if (this.turns === 0) return;
				await this.dismissPopups();
				await this.type("/compact");
				const before = this.truth.count("PreCompact");
				this.step("slash", { command: "/compact" });
				this.ctl.send(KEY.enter);
				// `working` is labelled by the PreCompact hook, `done` by PostCompact.
				const seen = Date.now() + 6000;
				while (Date.now() < seen && this.truth.count("PreCompact") === before) {
					await this.ctl.sleep(40);
				}
				if (this.truth.count("PreCompact") === before) return; // nothing to compact
				await this.waitUntil(
					"PostCompact hook",
					() => this.truth.state !== "working",
					180_000,
				);
				return;
			}
			case "idle":
				return this.idle(act.variant, act.seconds * 1000);
		}
	}

	/**
	 * Sit at the prompt. The true state does not change during any of these:
	 * nothing the user does to the input box or to a menu THEY opened makes
	 * the agent wait on them.
	 */
	private async idle(variant: IdleVariant, ms: number): Promise<void> {
		const rng = this.rng;
		const end = Date.now() + ms;
		const rest = async () => {
			while (Date.now() < end) {
				this.assertSound();
				await this.ctl.sleep(Math.min(2000, Math.max(0, end - Date.now())));
			}
		};
		await this.dismissPopups();
		await this.ctl.sleep(Math.min(ms / 3, rng.int(3000, 15_000)));
		await this.dismissPopups();
		switch (variant) {
			case "plain":
				break;
			case "draft": {
				// A prompt being written, with a question mark, never sent.
				const draft = rng.pick([
					"Do you want to proceed with the refactor?",
					"can you check why the build is slow",
					"1. Yes 2. No - which one should I pick?",
					"What should we do next?",
				]);
				for (const ch of draft) {
					this.ctl.send(ch);
					await this.ctl.sleep(rng.int(40, 220));
				}
				await this.ctl.sleep(rng.int(3000, 12_000));
				this.ctl.send(KEY.ctrlU);
				await this.ctl.sleep(300);
				for (let i = 0; i < draft.length + 2; i++) this.ctl.send(KEY.backspace);
				break;
			}
			case "slash-menu": {
				this.ctl.send("/");
				await this.ctl.sleep(rng.int(2000, 8000));
				if (rng.chance(0.5)) {
					this.ctl.send(KEY.down);
					await this.ctl.sleep(rng.int(500, 2000));
				}
				this.ctl.send(KEY.backspace);
				break;
			}
			case "help": {
				this.ctl.send("?");
				await this.ctl.sleep(rng.int(2000, 8000));
				this.ctl.send(KEY.backspace);
				break;
			}
			case "picker": {
				// A settings picker the USER opened and closes again.
				const command = rng.pick(USER_MENUS);
				await this.type(command);
				const submits = this.truth.count("UserPromptSubmit");
				this.step("slash", { command });
				this.ctl.send(KEY.enter);
				await this.ctl.sleep(rng.int(3000, 10_000));
				if (this.truth.count("UserPromptSubmit") > submits) {
					// This version ran it as a prompt: it is a turn, follow it.
					await this.followTurn({ answer: "yes" });
					break;
				}
				// Close it: some menus need Esc twice (search field first).
				for (let i = 0; i < 5 && !(await this.inputBoxUp()); i++) {
					this.ctl.send(KEY.esc);
					await this.ctl.sleep(1500);
				}
				if (!(await this.inputBoxUp())) {
					throw new IntegrityError(
						`menu ${command} did not close:\n${await this.text()}`,
					);
				}
				break;
			}
			case "resize":
				await this.resizeDance();
				break;
		}
		await rest();
		if (variant !== "plain" && (await this.dialogUp())) {
			throw new IntegrityError(
				`menu left open after idle:\n${await this.text()}`,
			);
		}
	}

	// --- end ---------------------------------------------------------------

	/**
	 * Quit Claude Code and stay at the shell prompt for a while. The SessionEnd
	 * hook labels the exit (`done`); the time at the shell keeps that label.
	 */
	private async quitToShell(): Promise<void> {
		if (this.now() === "working" || this.now() === "waiting") {
			this.truth.label("unknown", "driver.end");
			return;
		}
		await this.dismissPopups();
		const ends = this.truth.count("SessionEnd");
		if (this.rng.chance(0.6)) {
			await this.type("/exit");
			this.step("slash", { command: "/exit" });
			this.ctl.send(KEY.enter);
		} else {
			// The first Ctrl-C may only clear the input (or a suggested
			// prompt); press until Claude says goodbye. The exit itself is
			// labelled by the SessionEnd hook, not by these keys.
			this.step("ctrl-c-twice");
			for (let i = 0; i < 5 && this.truth.count("SessionEnd") === ends; i++) {
				this.ctl.send("\x03");
				await this.ctl.sleep(this.rng.int(300, 800));
			}
		}
		await this.waitUntil(
			"SessionEnd hook after quitting",
			() => this.truth.count("SessionEnd") > ends,
			20_000,
		);
		await this.ctl.sleep(this.rng.int(6000, 20_000));
		if (this.rng.chance(0.5)) {
			// An ordinary shell command under Claude's dead frame.
			this.ctl.send("ls\r");
			await this.ctl.sleep(this.rng.int(3000, 8000));
		}
		this.truth.label("unknown", "driver.end");
	}

	private async finish(): Promise<void> {
		this.assertSound();
		if (this.ctl.exited) return;
		if (this.plan.shellCommand) return this.quitToShell();
		if (this.plan.exitCleanly && this.truth.state !== "working") {
			await this.dismissPopups();
			await this.type("/exit");
			this.step("slash", { command: "/exit" });
			this.ctl.send(KEY.enter);
			const deadline = Date.now() + 8000;
			while (!this.ctl.exited && Date.now() < deadline) {
				await this.ctl.sleep(50);
			}
			if (this.ctl.exited) return;
		}
		this.truth.label("unknown", "driver.end");
	}
}
