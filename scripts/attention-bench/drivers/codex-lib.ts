// Shared plumbing of the Codex recording driver: throwaway CODEX_HOME +
// repo per session, the scripted Responses API, Codex's own hooks/notify
// wired into events.jsonl, and the labelling helpers.
//
// Where the truth in `label` events comes from (never from the adapter):
//   working  the driver's own Enter that submits a prompt / answers a dialog
//   waiting  Codex's `PermissionRequest` hook (basis hook.PermissionRequest);
//            for start-up dialogs the driver forced through config (trust,
//            hook review, model migration, sign-in) the STATE is known from
//            the config it wrote, the label is emitted once the dialog has
//            painted (basis driver.forced-…) so it is never early
//   done     the scripted model finished a tool-free response
//            (model.final-response), or the driver's own Esc / "no"
//   failed   the scripted model returned an error with retries exhausted
import { execFileSync, execSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { SessionEvent, SessionTier } from "../lib/format.js";
import { recordSession, type RecorderControl } from "../lib/recorder.js";
import {
	startMockResponses,
	type MockScenario,
	type MockServer,
} from "../mock-llm/openai-responses.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, "../../..");
const HOOK_LOGGER = path.join(HERE, "codex-hook-logger.mjs");

/** `<root>/<version>/node_modules/.bin/codex`, one npm prefix per version. */
export const INSTALL_ROOT =
	process.env.PHINGOO_CODEX_INSTALLS ??
	path.join(homedir(), ".cache/phingoo-attention/codex");
/** Throwaway homes and repos. Not under /tmp: Codex refuses helper binaries there. */
export const WORK_ROOT =
	process.env.PHINGOO_CODEX_WORK ?? "/var/tmp/phingoo-attention/codex";

export const HOOK_EVENTS = [
	"SessionStart",
	"UserPromptSubmit",
	"PreToolUse",
	"PermissionRequest",
	"PostToolUse",
	"Stop",
] as const;

export function codexBinary(version: string): string {
	return path.join(INSTALL_ROOT, version, "node_modules/.bin/codex");
}

function snake(event: string): string {
	return event.replace(
		/[A-Z]/g,
		(c, i: number) => (i ? "_" : "") + c.toLowerCase(),
	);
}

export type HomeOptions = {
	/** false = no provider at all: Codex shows its sign-in screen. */
	provider: boolean;
	/** Pre-trust the repo; false shows the folder-trust dialog. */
	trustProject: boolean;
	/** "trusted" pre-writes the trust hashes; "review" shows the review dialog. */
	hooks: "trusted" | "review" | "none";
	/** false leaves Codex free to show its "new model" start-up dialog. */
	suppressModelNotice: boolean;
	model: string;
	sandbox: "read-only" | "workspace-write";
	/** "untrusted" was removed from Codex: it now makes a config error. */
	approval: "on-request" | "untrusted";
	requestRetries: number;
	streamRetries: number;
	/** Raw TOML appended at top level (before tables). */
	extraToml?: string;
};

export const DEFAULT_HOME: HomeOptions = {
	provider: true,
	trustProject: true,
	hooks: "trusted",
	suppressModelNotice: true,
	model: "gpt-5.5",
	sandbox: "workspace-write",
	approval: "on-request",
	requestRetries: 0,
	streamRetries: 0,
};

function trustFile(version: string): string {
	return path.join(INSTALL_ROOT, version, "phingoo-hook-trust.json");
}

export function loadHookTrust(version: string): Record<string, string> | null {
	const f = trustFile(version);
	return existsSync(f)
		? (JSON.parse(readFileSync(f, "utf8")) as Record<string, string>)
		: null;
}

/** Read `[hooks.state."…:<event>:0:0"] trusted_hash` back out of config.toml. */
export function harvestHookTrust(version: string, home: string): number {
	const toml = readFileSync(path.join(home, "config.toml"), "utf8");
	const out: Record<string, string> = {};
	const re =
		/\[hooks\.state\."[^"]*:([a-z_]+):0:0"\]\s*\ntrusted_hash = "([^"]+)"/g;
	for (let m = re.exec(toml); m; m = re.exec(toml)) out[m[1]] = m[2];
	if (Object.keys(out).length > 0) {
		writeFileSync(trustFile(version), JSON.stringify(out, null, "\t"));
	}
	return Object.keys(out).length;
}

export function writeCodexHome(o: {
	home: string;
	repoDir: string;
	version: string;
	baseUrl: string | null;
	opts: HomeOptions;
}): void {
	mkdirSync(o.home, { recursive: true });
	const { opts } = o;
	const lines: string[] = [];
	if (opts.provider) {
		lines.push(`model = "${opts.model}"`, 'model_provider = "mock"');
	}
	lines.push(
		`approval_policy = "${opts.approval}"`,
		`sandbox_mode = "${opts.sandbox}"`,
		`notify = ["node", "${HOOK_LOGGER}", "notify"]`,
	);
	if (opts.extraToml) lines.push(opts.extraToml);
	if (opts.provider) {
		lines.push(
			"",
			"[model_providers.mock]",
			'name = "mock"',
			`base_url = "${o.baseUrl}"`,
			'wire_api = "responses"',
			'env_key = "PHINGOO_MOCK_KEY"',
			`request_max_retries = ${opts.requestRetries}`,
			`stream_max_retries = ${opts.streamRetries}`,
		);
	}
	if (opts.suppressModelNotice) {
		lines.push("", "[notice.model_migrations]", '"gpt-5.5" = "gpt-6-sol"');
	}
	if (opts.trustProject) {
		lines.push("", `[projects."${o.repoDir}"]`, 'trust_level = "trusted"');
	}
	if (opts.hooks !== "none") {
		const command = `node ${HOOK_LOGGER} hook`;
		const hooks: Record<string, unknown> = {};
		for (const e of HOOK_EVENTS) {
			hooks[e] = [{ hooks: [{ type: "command", command }] }];
		}
		const hooksFile = path.join(o.home, "hooks.json");
		writeFileSync(hooksFile, JSON.stringify({ hooks }, null, "\t"));
		if (opts.hooks === "trusted") {
			const trust = loadHookTrust(o.version);
			if (!trust) {
				throw new Error(
					`no hook trust hashes for codex ${o.version}: run the "hooks-review" scenario first`,
				);
			}
			lines.push("", "[hooks.state]");
			for (const e of HOOK_EVENTS) {
				const hash = trust[snake(e)];
				if (!hash) continue;
				lines.push(
					"",
					`[hooks.state."${hooksFile}:${snake(e)}:0:0"]`,
					`trusted_hash = "${hash}"`,
				);
			}
		}
	}
	writeFileSync(path.join(o.home, "config.toml"), `${lines.join("\n")}\n`);
}

export function makeRepo(
	repoDir: string,
	seedFiles: Record<string, string>,
): void {
	mkdirSync(repoDir, { recursive: true });
	for (const [name, text] of Object.entries(seedFiles)) {
		const f = path.join(repoDir, name);
		mkdirSync(path.dirname(f), { recursive: true });
		writeFileSync(f, text);
	}
	execSync(
		"git init -q && git add -A && git -c user.email=bench@example.invalid -c user.name=bench commit -qm init",
		{ cwd: repoDir },
	);
}

export type ModelEvent = { name: string; data: Record<string, unknown> };

/** What a scenario's `drive` gets: the recorder plus Codex-specific helpers. */
export type CodexSession = {
	ctl: RecorderControl;
	mock: MockServer | null;
	version: string;
	home: string;
	repoDir: string;
	label(
		state: "working" | "waiting" | "done" | "failed" | "unknown",
		basis: string,
	): void;
	/** Type a prompt into the composer and submit it; labels `working`. */
	submit(text: string, opts?: { perCharMs?: number }): Promise<void>;
	/** Type without submitting (no label). */
	type(text: string, perCharMs?: number): Promise<void>;
	/** Resolve with the first model event (past or future) matching. */
	waitModel(
		match: (e: ModelEvent) => boolean,
		timeoutMs: number,
	): Promise<ModelEvent>;
	/** Resolve when hook event number `nth` (1-based) named `name` was logged. */
	waitHook(name: string, nth: number, timeoutMs: number): Promise<SessionEvent>;
	/** Wait for the tool-free response that ends turn `nth` (1-based). */
	waitTurnEnd(nth: number, timeoutMs: number): Promise<void>;
	/** Wait for approval dialog `nth`; `waiting` is labelled by the hook. */
	waitApproval(nth: number, timeoutMs: number): Promise<void>;
	/**
	 * Wait for user question `nth` (the scripted model called
	 * `request_user_input`). The lib labels `waiting` 400 ms after the call
	 * was sent, once no follow-up request shows Codex rejected the tool.
	 */
	waitQuestion(nth: number, timeoutMs: number): Promise<void>;
	/** Main model requests received so far. */
	requests(): number;
	/** A start-up dialog forced through config: wait for paint, label waiting. */
	forcedDialog(
		screen: RegExp,
		basis: string,
		timeoutMs?: number,
	): Promise<void>;
	/** Print the screen (driver development). */
	dump(tag: string): Promise<void>;
};

export type CodexPlan = {
	id: string;
	version: string;
	repo: string;
	scenario: string;
	tier: SessionTier;
	cols: number;
	rows: number;
	home?: Partial<HomeOptions>;
	mock?: MockScenario;
	args?: string[];
	seedFiles?: Record<string, string>;
	maxSeconds?: number;
	drive(s: CodexSession): Promise<void>;
};

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function killHomeProcesses(home: string): void {
	// Newer Codex leaves a per-CODEX_HOME background app-server behind.
	try {
		execFileSync("pkill", ["-9", "-f", home], { stdio: "ignore" });
	} catch {
		// nothing matched
	}
}

/** Record one planned Codex session. Returns the session directory. */
export async function runCodexPlan(
	plan: CodexPlan,
	flags: { dump?: boolean; repoRoot?: string } = {},
): Promise<string> {
	const base = path.join(WORK_ROOT, plan.id);
	rmSync(base, { recursive: true, force: true });
	const home = path.join(base, "home");
	const repoDir = path.join(base, plan.repo);
	const homeOpts: HomeOptions = { ...DEFAULT_HOME, ...plan.home };
	makeRepo(
		repoDir,
		plan.seedFiles ?? {
			"README.md": `# ${plan.repo}\n\nThrowaway bench repo.\n`,
		},
	);

	let mock: MockServer | null = null;
	const modelEvents: ModelEvent[] = [];
	const modelWaiters = new Set<() => void>();
	let questionsLabelled = 0;
	let eventsFile = "";
	const labelLine = (state: string, basis: string) => {
		if (!eventsFile) return;
		const line: SessionEvent = {
			ts: Date.now(),
			kind: "driver",
			name: "label",
			data: { state, basis },
		};
		writeFileSync(eventsFile, `${JSON.stringify(line)}\n`, { flag: "a" });
	};

	try {
		return await recordSession({
			repoRoot: flags.repoRoot ?? REPO_ROOT,
			meta: {
				id: plan.id,
				cli: "codex",
				cliVersion: plan.version,
				tier: plan.tier,
				repo: plan.repo,
				scenario: plan.scenario,
				origin: "phingoo",
			},
			command: codexBinary(plan.version),
			args: plan.args ?? [],
			cwd: repoDir,
			cols: plan.cols,
			rows: plan.rows,
			maxSeconds: plan.maxSeconds ?? 420,
			env: { CODEX_HOME: home, PHINGOO_MOCK_KEY: "sk-scripted-not-a-key" },
			async prepare(ctx) {
				eventsFile = ctx.eventsFile;
				if (homeOpts.provider) {
					mock = await startMockResponses({
						scenario: plan.mock ?? { steps: [] },
						eventsFile: ctx.eventsFile,
						onEvent(name, data) {
							const d = data as Record<string, unknown>;
							// The model answered without asking for a tool: Codex
							// ends the turn on this response.
							if (name === "response-complete" && d.final === true) {
								labelLine("done", "model.final-response");
							}
							if (name === "response-complete" && d.tag === "user-question") {
								// A question for the user went out. If Codex had
								// rejected the tool it would re-request at once.
								const sent = modelEvents.filter(
									(e) => e.name === "request",
								).length;
								setTimeout(() => {
									const now = modelEvents.filter(
										(e) => e.name === "request",
									).length;
									if (now === sent) {
										labelLine("waiting", "model.sent-user-question");
										questionsLabelled++;
									}
								}, 400);
							}
							if (name === "response-error" && d.tag === "terminal-error") {
								labelLine("failed", "model.error-retries-exhausted");
							}
							modelEvents.push({ name, data: d });
							for (const w of modelWaiters) w();
						},
					});
				}
				writeCodexHome({
					home,
					repoDir,
					version: plan.version,
					baseUrl: mock?.baseUrl ?? null,
					opts: homeOpts,
				});
				return { PHINGOO_ATTENTION_EVENTS: ctx.eventsFile };
			},
			async drive(ctl) {
				let hookOffset = 0;
				const hookSeen: SessionEvent[] = [];
				let approvalsLabelled = 0;
				const pollHooks = () => {
					const lines = readFileSync(ctl.eventsFile, "utf8").split("\n");
					// The last element is "" or a partial line: never consume it.
					for (; hookOffset < lines.length - 1; hookOffset++) {
						let e: SessionEvent;
						try {
							e = JSON.parse(lines[hookOffset]) as SessionEvent;
						} catch {
							continue;
						}
						if (e.kind !== "hook") continue;
						hookSeen.push(e);
						if (e.name === "PermissionRequest") {
							approvalsLabelled++;
							ctl.event("label", {
								state: "waiting",
								basis: "hook.PermissionRequest",
							});
						}
					}
				};
				const poller = setInterval(pollHooks, 40);
				const s: CodexSession = {
					ctl,
					mock,
					version: plan.version,
					home,
					repoDir,
					label: (state, basis) => ctl.event("label", { state, basis }),
					async type(text, perCharMs = 0) {
						if (perCharMs <= 0) {
							ctl.send(text);
							await ctl.sleep(250);
							return;
						}
						for (const ch of text) {
							ctl.send(ch);
							await ctl.sleep(perCharMs);
						}
					},
					async submit(text, o) {
						await s.type(text, o?.perCharMs ?? 0);
						// Driving only: Codex treats a fast burst followed by Enter as
						// a paste, so wait until the draft is painted before Enter.
						const head = text
							.slice(0, 12)
							.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
						await ctl.waitFor(new RegExp(`› ${head}`), 15000);
						await ctl.sleep(500);
						const before = modelEvents.filter(
							(e) => e.name === "request",
						).length;
						ctl.send("\r");
						s.label("working", "driver.submit-prompt");
						// Driving check: the prompt really went to the model.
						await s.waitModel(
							(e) =>
								e.name === "request" &&
								modelEvents.filter((x) => x.name === "request").length > before,
							20000,
						);
					},
					async waitModel(match, timeoutMs) {
						const deadline = Date.now() + timeoutMs;
						let from = 0;
						for (;;) {
							for (; from < modelEvents.length; from++) {
								if (match(modelEvents[from])) return modelEvents[from];
							}
							const left = deadline - Date.now();
							if (left <= 0 || ctl.exited) {
								throw new Error("waitModel timed out");
							}
							await new Promise<void>((resolve) => {
								const done = () => {
									modelWaiters.delete(done);
									clearTimeout(t);
									resolve();
								};
								const t = setTimeout(done, Math.min(left, 500));
								modelWaiters.add(done);
							});
						}
					},
					async waitHook(name, nth, timeoutMs) {
						const deadline = Date.now() + timeoutMs;
						for (;;) {
							const hits = hookSeen.filter((e) => e.name === name);
							if (hits.length >= nth) return hits[nth - 1];
							if (Date.now() > deadline || ctl.exited) {
								throw new Error(`waitHook ${name}#${nth} timed out`);
							}
							await sleep(40);
						}
					},
					async waitTurnEnd(nth, timeoutMs) {
						let seen = 0;
						await s.waitModel((e) => {
							if (e.name === "response-complete" && e.data.final === true)
								seen++;
							return seen >= nth;
						}, timeoutMs);
					},
					async waitApproval(nth, timeoutMs) {
						const deadline = Date.now() + timeoutMs;
						while (approvalsLabelled < nth) {
							if (Date.now() > deadline || ctl.exited) {
								throw new Error(`waitApproval #${nth} timed out`);
							}
							await sleep(40);
						}
					},
					async waitQuestion(nth, timeoutMs) {
						const deadline = Date.now() + timeoutMs;
						while (questionsLabelled < nth) {
							if (Date.now() > deadline || ctl.exited) {
								throw new Error(`waitQuestion #${nth} timed out`);
							}
							await sleep(40);
						}
					},
					requests: () =>
						modelEvents.filter((e) => e.name === "request").length,
					async forcedDialog(screen, basis, timeoutMs = 20000) {
						await ctl.waitFor(screen, timeoutMs);
						s.label("waiting", basis);
					},
					async dump(tag) {
						if (!flags.dump) return;
						const lines = await ctl.screen();
						while (lines.length && lines[lines.length - 1] === "") lines.pop();
						console.log(
							`----- ${plan.id} ${tag} @${ctl.elapsedMs()}ms\n${lines.map((l) => `|${l}`).join("\n")}`,
						);
					},
				};
				// Host-stall monitor. The bench machine is shared; when this
				// process is starved, key presses, labels and the screen drift
				// apart for reasons that have nothing to do with Codex. Lags over
				// 1 s are logged; a session with a stall of 5 s or more is
				// marked as a driver error (the bench skips it). The rule looks
				// at the host clock only, never at what any detector says.
				let lastTick = Date.now();
				let maxLag = 0;
				const lagTimer = setInterval(() => {
					const now = Date.now();
					const lag = now - lastTick - 100;
					lastTick = now;
					if (lag > maxLag) maxLag = lag;
					if (lag > 1000) ctl.event("host-lag", { lagMs: lag });
				}, 100);
				try {
					await plan.drive(s);
					if (maxLag >= 5000) {
						throw new Error(
							`host stalled for ${maxLag} ms during the recording`,
						);
					}
				} catch (err) {
					await s.dump(`driver-error ${String(err).split("\n")[0]}`);
					throw err;
				} finally {
					clearInterval(lagTimer);
					ctl.event("host-lag-max", { lagMs: maxLag });
					clearInterval(poller);
					pollHooks();
					if (!ctl.exited) s.label("unknown", "driver.end");
					if (homeOpts.hooks === "review") harvestHookTrust(plan.version, home);
				}
			},
		});
	} finally {
		await (mock as MockServer | null)?.close();
		killHomeProcesses(home);
		rmSync(base, { recursive: true, force: true });
	}
}
