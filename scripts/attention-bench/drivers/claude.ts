// Recording driver for REAL Claude Code sessions (tier `real-model`).
//
//   npx tsx --tsconfig scripts/tsconfig.tsx.json \
//     scripts/attention-bench/drivers/claude.ts \
//     --cli-version 2.1.352 --count 40 --concurrency 3 --seed 7
//
// Each session: a fresh throwaway git repo (distinct name -> split key), a
// private Claude config dir, project-level hooks for every hook event that
// append the raw payload to the session's events.jsonl, then a seeded random
// list of acts (permission dialogs answered after 2-20 s, plan approval,
// questions, auto-accepted multi-tool work, long commands, Esc interrupts,
// /clear, /compact, resizes, idle stretches). See claude-session.ts for the
// acts and claude-truth.ts for how labels are derived (hooks + keys only).
//
// Claude Code versions are installed side by side with
//   npm i --prefix <root>/cc/<version> @anthropic-ai/claude-code@<version>
// (`--cli-root`, default $PHINGOO_BENCH_CLI_ROOT or the scratchpad).
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { loadavg } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	type RecordOptions,
	type RecorderControl,
	recordSession,
} from "../lib/recorder.js";
import { loadSplit, splitOf } from "../lib/split.js";
import {
	type Rng,
	type ThrowawayRepo,
	makeRepo,
	makeRng,
} from "./claude-repos.js";
import {
	type Act,
	ClaudeSession,
	type IdleVariant,
	type PermissionMode,
	type SessionPlan,
} from "./claude-session.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../../..");
const HOOK_SCRIPT = path.join(HERE, "claude-hook.sh");

// Every hook event Claude Code documents that only OBSERVES. WorktreeCreate /
// WorktreeRemove replace built-in behaviour and FileChanged needs a matcher,
// so they are left out. Unknown names are ignored by older versions (checked
// on 2.1.118: the listed hooks still fire).
export const CLAUDE_HOOK_EVENTS = [
	"SessionStart",
	"SessionEnd",
	"Setup",
	"InstructionsLoaded",
	"UserPromptSubmit",
	"UserPromptExpansion",
	"PreToolUse",
	"PermissionRequest",
	"PermissionDenied",
	"PostToolUse",
	"PostToolUseFailure",
	"PostToolBatch",
	"Notification",
	"SubagentStart",
	"SubagentStop",
	"TaskCreated",
	"TaskCompleted",
	"TeammateIdle",
	"Stop",
	"StopFailure",
	"PreCompact",
	"PostCompact",
	"Elicitation",
	"ElicitationResult",
	"ConfigChange",
	"CwdChanged",
] as const;

function writeHookSettings(repoDir: string): void {
	const hooks: Record<string, unknown> = {};
	for (const event of CLAUDE_HOOK_EVENTS) {
		hooks[event] = [
			{
				hooks: [
					{
						type: "command",
						command: `bash ${JSON.stringify(HOOK_SCRIPT)} ${event}`,
					},
				],
			},
		];
	}
	mkdirSync(path.join(repoDir, ".claude"), { recursive: true });
	writeFileSync(
		path.join(repoDir, ".claude", "settings.json"),
		`${JSON.stringify({ hooks }, null, 2)}\n`,
	);
}

type ConfigKind = "fresh" | "seeded" | "trusted";

/** A private Claude config dir, so sessions never touch the user's own. */
function writeConfig(
	configDir: string,
	kind: ConfigKind,
	version: string,
	repoDir: string,
): void {
	mkdirSync(configDir, { recursive: true });
	if (kind === "fresh") return; // full first-run: theme, security notes, trust
	const config: Record<string, unknown> = {
		hasCompletedOnboarding: true,
		lastOnboardingVersion: version,
	};
	if (kind === "trusted") {
		config.projects = { [repoDir]: { hasTrustDialogAccepted: true } };
	}
	writeFileSync(path.join(configDir, ".claude.json"), JSON.stringify(config));
}

// ---------------------------------------------------------------------------
// Session plans

const IDLE_VARIANTS: readonly (readonly [IdleVariant, number])[] = [
	["plain", 0.3],
	["draft", 0.18],
	["slash-menu", 0.1],
	["picker", 0.22],
	["resize", 0.1],
	["help", 0.1],
];

function mainAct(rng: Rng, mode: PermissionMode): Act {
	const yesNo = (pNo: number) =>
		(rng.chance(pNo) ? "no" : "yes") as "yes" | "no";
	const question = (): Act => ({
		kind: "question",
		typeahead: rng.chance(0.3),
	});
	// Dialog look-alikes in the transcript, in every permission mode.
	if (rng.chance(0.2)) {
		return {
			kind: "decoy",
			how: rng.pick(["print", "cat", "edit"]),
			answer: mode === "default" || mode === "acceptEdits" ? yesNo(0.2) : "yes",
		};
	}
	const interrupt = (): Act => ({
		kind: "interrupt",
		during: rng.chance(0.55) ? "text" : "command",
	});
	const longRun = (): Act => ({ kind: "long-run", resize: rng.chance(0.4) });
	if (mode === "default") {
		return rng.weighted<() => Act>([
			[() => ({ kind: "bash", answer: yesNo(0.28) }), 4.2],
			[() => ({ kind: "edit", answer: yesNo(0.28) }), 2.8],
			[() => ({ kind: "ask", answer: yesNo(0.2) }), 1.9],
			[question, 1.5],
			[() => ({ kind: "fix-tests" }), 1.5],
			[longRun, 1.2],
			[interrupt, 1.4],
		])();
	}
	if (mode === "acceptEdits") {
		return rng.weighted<() => Act>([
			[() => ({ kind: "fix-tests" }), 3],
			[() => ({ kind: "bash", answer: yesNo(0.25) }), 1.5],
			[() => ({ kind: "edit", answer: "yes" }), 1],
			[question, 1.5],
			[() => ({ kind: "ask", answer: yesNo(0.2) }), 1.2],
			[longRun, 1],
			[interrupt, 0.8],
		])();
	}
	return rng.weighted<() => Act>([
		[() => ({ kind: "fix-tests" }), 3],
		[() => ({ kind: "bash", answer: "yes" }), 1],
		[question, 1.5],
		[() => ({ kind: "ask", answer: yesNo(0.2) }), 1.5],
		[longRun, 1.2],
		[interrupt, 1],
		[() => ({ kind: "subagent" }), 1],
	])();
}

export function planSession(
	rng: Rng,
	repo: ThrowawayRepo,
	only: string | null,
): SessionPlan {
	const idle = (): Act => ({
		kind: "idle",
		variant: rng.weighted(IDLE_VARIANTS),
		seconds: rng.int(30, 120),
	});
	if (!only && rng.chance(0.05)) {
		return {
			repo,
			mode: "default",
			brokenModel: true,
			exitCleanly: rng.chance(0.5),
			acts: [
				{ kind: "prompt-fails" },
				{ kind: "idle", variant: "plain", seconds: rng.int(20, 60) },
				{ kind: "prompt-fails" },
			],
		};
	}
	const mode = rng.weighted<PermissionMode>([
		["default", 0.52],
		["acceptEdits", 0.13],
		["plan", 0.15],
		["auto", 0.2],
	]);
	const acts: Act[] = [];
	if (only) {
		const forced = JSON.parse(only) as Act;
		acts.push(forced);
		return {
			repo,
			mode:
				forced.kind === "plan" ? "plan" : mode === "plan" ? "default" : mode,
			acts,
			exitCleanly: rng.chance(0.5),
			brokenModel: false,
		};
	}
	if (mode === "plan") {
		acts.push({ kind: "plan", answer: rng.chance(0.3) ? "no" : "yes" });
	}
	const count = rng.int(2, 3) - (mode === "plan" ? 1 : 0);
	for (let i = 0; i < count; i++) {
		acts.push(mainAct(rng, mode === "plan" ? "auto" : mode));
	}
	if (rng.chance(0.18)) acts.push({ kind: "clear" });
	if (rng.chance(0.15)) acts.push({ kind: "compact" });
	// One or two idle stretches anywhere, including before the first prompt.
	const idles = rng.chance(0.3) ? 2 : 1;
	for (let i = 0; i < idles; i++) {
		acts.splice(rng.int(0, acts.length), 0, idle());
	}
	return {
		repo,
		mode,
		acts,
		exitCleanly: rng.chance(0.45),
		brokenModel: false,
	};
}

// ---------------------------------------------------------------------------
// Usage (to keep an eye on spend): tokens from the session's own transcripts.

type Usage = {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
};

function collectUsage(configDir: string): Usage {
	const usage: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
	const seen = new Set<string>();
	const walk = (dir: string) => {
		if (!existsSync(dir)) return;
		for (const name of readdirSync(dir)) {
			const file = path.join(dir, name);
			if (statSync(file).isDirectory()) walk(file);
			else if (name.endsWith(".jsonl")) {
				for (const line of readFileSync(file, "utf8").split("\n")) {
					if (!line.includes('"usage"')) continue;
					try {
						const rec = JSON.parse(line) as {
							message?: { id?: string; usage?: Record<string, number> };
						};
						const u = rec.message?.usage;
						const id = rec.message?.id;
						if (!u || !id || seen.has(id)) continue;
						seen.add(id);
						usage.input += u.input_tokens ?? 0;
						usage.output += u.output_tokens ?? 0;
						usage.cacheRead += u.cache_read_input_tokens ?? 0;
						usage.cacheWrite += u.cache_creation_input_tokens ?? 0;
					} catch {
						// torn line
					}
				}
			}
		}
	};
	walk(path.join(configDir, "projects"));
	return usage;
}

// ---------------------------------------------------------------------------
// Runner

type RunOptions = {
	version: string;
	count: number;
	concurrency: number;
	seed: number;
	runId: string;
	cliRoot: string;
	workRoot: string;
	only: string | null;
	/** Force (true/false) launching from an interactive shell. */
	shell: boolean | null;
	/** Force one TERM value instead of the weighted mix. */
	term: string | null;
	/** Do not START a session while the 1-minute load is above this. */
	startLoad: number;
	/** Discard a session during which the 1-minute load went above this. */
	maxLoad: number;
};

const SIZES: readonly (readonly [readonly [number, number], number])[] = [
	[[120, 40], 0.4],
	[[100, 30], 0.15],
	[[140, 45], 0.15],
	[[80, 24], 0.08],
	[[200, 55], 0.1],
	[[110, 35], 0.12],
];

function claudeBinary(cliRoot: string, version: string): string {
	const local = path.join(
		cliRoot,
		"cc",
		version,
		"node_modules",
		".bin",
		"claude",
	);
	if (existsSync(local)) return local;
	throw new Error(
		`Claude Code ${version} is not installed at ${local}; run: npm i --prefix ${path.join(cliRoot, "cc", version)} @anthropic-ai/claude-code@${version}`,
	);
}

function versionAtLeast(
	version: string,
	major: number,
	minor: number,
	patch: number,
): boolean {
	const [a, b, c] = version.split(".").map(Number);
	return a !== major ? a > major : b !== minor ? b > minor : c >= patch;
}

/** Older versions resolve the `haiku` alias to a pricier, older model. */
function modelArg(version: string): string {
	return versionAtLeast(version, 2, 1, 340) ? "haiku" : "claude-haiku-5-5";
}

async function recordOne(
	opts: RunOptions,
	index: number,
): Promise<Record<string, unknown>> {
	// Version in the seed and in the repo name: two versions recorded with
	// the same run id still get different repos and different plans.
	const patch = Number(opts.version.split(".")[2] ?? 0);
	const rng = makeRng(opts.seed * 100_003 + index * 7919 + patch * 31 + 17);
	const serial = `${opts.runId}${patch.toString(36)}${index.toString(36)}`;
	const repo = makeRepo(path.join(opts.workRoot, "repos"), rng, serial);
	const plan = planSession(rng, repo, opts.only);
	// Before 2.1.301 a fresh config stops at the sign-in screen (recorded as a
	// short `no-login` session), so only a few sessions go there.
	const freshShare = versionAtLeast(opts.version, 2, 1, 301) ? 0.15 : 0.04;
	const configKind = rng.weighted<ConfigKind>([
		["trusted", 0.45],
		["seeded", 0.55 - freshShare],
		["fresh", freshShare],
	]);
	const configDir = path.join(opts.workRoot, "config", repo.name);
	writeConfig(configDir, configKind, opts.version, repo.dir);
	writeHookSettings(repo.dir);
	const [cols, rows] = rng.weighted(SIZES);
	// Terminal types change the glyphs Claude Code draws (TERM=linux falls
	// back to ASCII: `>` for the menu cursor), NO_COLOR the styling.
	const term = rng.weighted<string>([
		["xterm-256color", opts.term ? 0 : 0.7],
		["linux", opts.term ? 0 : 0.12],
		["xterm", opts.term ? 0 : 0.09],
		["screen-256color", opts.term ? 0 : 0.09],
		[opts.term ?? "xterm-256color", opts.term ? 1 : 0],
	]);
	const noColor = rng.chance(0.08);
	// Some sessions start Claude Code from an interactive shell, as in a
	// terminal tab, and return to the shell prompt at the end.
	const viaShell = opts.shell ?? rng.chance(0.15);
	const claudeArgs = [
		"--model",
		plan.brokenModel ? "claude-nonexistent-9" : modelArg(opts.version),
		"--permission-mode",
		plan.mode,
	];
	const binary = claudeBinary(opts.cliRoot, opts.version);
	if (viaShell) plan.shellCommand = [binary, ...claudeArgs].join(" ");
	const id = `claude-${opts.version}-${serial}`;
	const meta: RecordOptions["meta"] = {
		id,
		cli: "claude",
		cliVersion: opts.version,
		tier: "real-model",
		repo: repo.name,
		scenario: `${plan.brokenModel ? "broken-model" : plan.mode}/${configKind}:${plan.acts
			.map((a) => a.kind)
			.join(
				",",
			)}${term === "xterm-256color" ? "" : `@${term}`}${noColor ? "@no-color" : ""}${viaShell ? "@shell" : ""}`,
		origin: "phingoo",
	};
	plan.onLoginScreen = () => {
		// recordSession writes meta.json from this object at the end.
		meta.tier = "no-login";
		meta.scenario = "fresh:login-screen";
	};
	const split = splitOf(meta, loadSplit(REPO_ROOT));
	let failure: string | null = null;
	let control: RecorderControl | null = null;
	let peakLoad = 0;
	const startedAt = Date.now();
	const dir = await recordSession({
		repoRoot: REPO_ROOT,
		meta,
		command: viaShell ? "bash" : binary,
		args: viaShell ? ["--noprofile", "--norc", "-i"] : claudeArgs,
		cwd: repo.dir,
		cols,
		rows,
		maxSeconds: 1200,
		env: {
			CLAUDE_CONFIG_DIR: configDir,
			DISABLE_AUTOUPDATER: "1",
			TERM: term,
			...(viaShell ? { PS1: "\\u@\\h:\\W\\$ " } : {}),
			...(noColor ? { NO_COLOR: "1" } : {}),
		},
		prepare: async ({ eventsFile }) => ({ PHINGOO_BENCH_EVENTS: eventsFile }),
		drive: async (ctl: RecorderControl) => {
			control = ctl;
			// Real-time recordings are only as good as the machine's timing:
			// log the load, and give the session up when the box is swamped
			// (the TUI then paints seconds late and hooks lag their dialogs).
			let overloaded: number | null = null;
			const loadTimer = setInterval(() => {
				const load = loadavg()[0];
				peakLoad = Math.max(peakLoad, load);
				ctl.event("step", { name: "load", data: { load1: load } });
				if (load > opts.maxLoad) overloaded = load;
			}, 10_000);
			try {
				const session = new ClaudeSession(ctl, rng, plan, { cols, rows });
				session.abortReason = () =>
					overloaded === null
						? null
						: `machine overloaded (1-min load ${overloaded.toFixed(1)})`;
				await session.run();
			} catch (err) {
				failure = String(err instanceof Error ? err.message : err);
				throw err;
			} finally {
				clearInterval(loadTimer);
			}
		},
	});
	// The recorder gives a killed CLI 3 s; on a loaded machine it can take
	// longer, and it still writes (config, the exit event) until it is gone.
	const exitDeadline = Date.now() + 30_000;
	while (
		!(control as RecorderControl | null)?.exited &&
		Date.now() < exitDeadline
	) {
		await new Promise((r) => setTimeout(r, 200));
	}
	const usage = collectUsage(configDir);
	rmSync(configDir, {
		recursive: true,
		force: true,
		maxRetries: 5,
		retryDelay: 300,
	});
	rmSync(repo.dir, {
		recursive: true,
		force: true,
		maxRetries: 5,
		retryDelay: 300,
	});
	if (failure !== null) {
		// The driver lost track of the truth: the labels of this session are
		// not ground truth, so it does not enter the benchmark. Corpus-bound
		// rejects are kept outside the repo for debugging the DRIVER; a reject
		// bound for held-out is deleted unseen.
		if (split === "corpus") {
			const rejected = path.join(opts.workRoot, "rejected", id);
			mkdirSync(path.dirname(rejected), { recursive: true });
			rmSync(rejected, { recursive: true, force: true });
			renameSync(dir, rejected);
		} else {
			rmSync(dir, { recursive: true, force: true });
		}
	}
	return {
		id,
		version: opts.version,
		split,
		ok: failure === null,
		failure: failure === null ? null : String(failure).split("\n")[0],
		scenario: meta.scenario,
		seconds: Math.round((Date.now() - startedAt) / 1000),
		peakLoad: Math.round(peakLoad * 10) / 10,
		usage,
	};
}

function arg(name: string, fallback: string | null = null): string | null {
	const i = process.argv.indexOf(`--${name}`);
	return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback;
}

async function main(): Promise<void> {
	const cliRoot =
		arg("cli-root") ??
		process.env.PHINGOO_BENCH_CLI_ROOT ??
		"/tmp/claude-0/s/559388172298/scratchpad";
	const version = arg("cli-version");
	if (!version) throw new Error("--cli-version <x.y.z> is required");
	const opts: RunOptions = {
		version,
		count: Number(arg("count", "1")),
		concurrency: Number(arg("concurrency", "3")),
		seed: Number(arg("seed", String(Date.now() % 100_000))),
		runId: arg("run") ?? Date.now().toString(36).slice(-5),
		cliRoot,
		workRoot: arg("work-root") ?? path.join(cliRoot, "claude-bench-work"),
		only: arg("only"),
		term: arg("term"),
		shell: arg("shell") === null ? null : arg("shell") === "1",
		startLoad: Number(arg("start-load", "5")),
		maxLoad: Number(arg("max-load", "10")),
	};
	// The nested CLI must look like a person's terminal, not like the agent
	// session this script may itself be running in: drop every inherited
	// Claude/agent-runner variable (the login is not carried by any of them).
	for (const key of Object.keys(process.env)) {
		if (/^(CLAUDE|CCR_|ANTHROPIC_|MCP_|CODEX_|OTEL_)/.test(key)) {
			delete process.env[key];
		}
	}
	// A hook or exit event racing a discarded session's directory must not
	// take the whole run down.
	process.on("uncaughtException", (err) => {
		console.error(`uncaught: ${String(err)}`);
	});
	mkdirSync(opts.workRoot, { recursive: true });
	const logFile = path.join(opts.workRoot, "runs.jsonl");
	let next = 0;
	let ok = 0;
	let failed = 0;
	const worker = async () => {
		for (;;) {
			const index = next++;
			if (index >= opts.count) return;
			while (loadavg()[0] > opts.startLoad) {
				await new Promise((r) => setTimeout(r, 5000 + Math.random() * 5000));
			}
			let result: Record<string, unknown>;
			try {
				result = await recordOne(opts, index);
			} catch (err) {
				result = {
					index,
					version,
					ok: false,
					failure: `runner: ${String(err)}`,
				};
			}
			if (result.ok) ok++;
			else failed++;
			appendFileSync(
				logFile,
				`${JSON.stringify({ at: Date.now(), ...result })}\n`,
			);
			console.log(
				`[${ok + failed}/${opts.count}] ${result.id} ${result.split} ${result.ok ? "ok" : `REJECTED: ${result.failure}`} (${result.seconds}s) ${result.scenario}`,
			);
		}
	};
	await Promise.all(Array.from({ length: opts.concurrency }, worker));
	console.log(`done: ${ok} recorded, ${failed} rejected (run ${opts.runId})`);
}

if (
	process.argv[1] &&
	path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
	main().then(
		() => process.exit(0),
		(err) => {
			console.error(err);
			process.exit(1);
		},
	);
}
