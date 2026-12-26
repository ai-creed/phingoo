// Recording driver for REAL Codex sessions (tier `real-model`): the real
// `codex` binary signed in with a ChatGPT login, a real model, a throwaway
// repo per session.
//
//   PHINGOO_CODEX_INSTALLS=<root> PHINGOO_CODEX_LOGIN_HOME=<signed-in CODEX_HOME> \
//   npx tsx --tsconfig scripts/tsconfig.tsx.json \
//     scripts/attention-bench/drivers/codex-real.ts \
//     --cli-version 0.172.0 --count 12 --concurrency 2 --seed 3
//
// Each session gets a private CODEX_HOME (config.toml, hooks.json wired to
// events.jsonl, and the login copied file to file, deleted afterwards), a
// fresh repo with a distinct name (the split key) and a seeded list of acts.
// See codex-real-session.ts for the acts and for where labels come from
// (Codex's hooks, its rollout transcript and the driver's own keys).
//
// It runs on somebody's subscription: prompts are tiny, the model is the
// cheapest one at low reasoning effort, at most 2 sessions run at once, and
// the run stops when Codex reports a rate limit or `--max-used` percent of
// the usage window.
//
// Flags: --only '<act json>'  --dump (print screens)  --scratch <dir>
//        (record under a scratch root instead of benchmarks/attention)
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { loadavg } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	type RecordOptions,
	type RecorderControl,
	recordSession,
} from "../lib/recorder.js";
import { loadSplit, splitOf } from "../lib/split.js";
import { type Rng, makeRepo, makeRng } from "./claude-repos.js";
import {
	DEFAULT_HOME,
	REPO_ROOT,
	WORK_ROOT,
	codexBinary,
	loadHookTrust,
	writeCodexHome,
} from "./codex-lib.js";
import {
	type Answer,
	CodexRealSession,
	type RealAct,
	type RealPlan,
	copyLogin,
} from "./codex-real-session.js";

/** Cheapest listed model; low effort still drives the whole TUI. */
const MODEL = process.env.PHINGOO_CODEX_REAL_MODEL ?? "gpt-5.6-luna";

function planSession(
	rng: Rng,
	repo: RealPlan["repo"],
	only: string | null,
): RealPlan {
	const idle = (): RealAct => ({
		kind: "idle",
		variant: rng.weighted([
			["plain", 0.45],
			["draft", 0.2],
			["slash-menu", 0.15],
			["resize", 0.2],
		] as const),
		seconds: rng.int(20, 120),
	});
	const base = {
		repo,
		trustDialog: rng.chance(0.15),
		exitCleanly: rng.chance(0.3),
		brokenModel: false,
	};
	if (only) {
		const act = JSON.parse(only) as RealAct;
		return {
			...base,
			brokenModel: act.kind === "prompt-fails",
			sandbox:
				act.kind === "approve-command" || act.kind === "approve-patch"
					? "read-only"
					: "workspace-write",
			acts: [act],
		};
	}
	if (rng.chance(0.08)) {
		return {
			...base,
			sandbox: "workspace-write",
			brokenModel: true,
			acts: [
				{ kind: "prompt-fails" },
				{ kind: "idle", variant: "plain", seconds: rng.int(20, 50) },
				{ kind: "prompt-fails" },
				{ kind: "idle", variant: "plain", seconds: rng.int(10, 30) },
			],
		};
	}
	const answer = (pNo: number): Answer =>
		rng.chance(pNo) ? "no" : rng.chance(0.15) ? "always" : "yes";
	const acts: RealAct[] = [];
	// Read-only sandbox: every write needs the user (approval dialogs).
	const gated = rng.chance(0.6);
	const count = rng.int(2, 4);
	for (let i = 0; i < count; i++) {
		if (gated) {
			acts.push(
				rng.weighted<() => RealAct>([
					[
						() => ({
							kind: "approve-command",
							answer: answer(0.35),
							waitSec: rng.int(2, 25),
						}),
						4,
					],
					[
						() => ({
							kind: "approve-patch",
							answer: answer(0.35),
							waitSec: rng.int(2, 25),
						}),
						3.5,
					],
					[() => ({ kind: "text" }), 1.5],
					[() => ({ kind: "command" }), 1],
					[() => ({ kind: "multi-tool" }), 1],
				])(),
			);
		} else {
			acts.push(
				rng.weighted<() => RealAct>([
					[() => ({ kind: "text" }), 2.5],
					[() => ({ kind: "command" }), 1.5],
					[() => ({ kind: "multi-tool" }), 2.5],
					[() => ({ kind: "fix-tests" }), 2],
					[() => ({ kind: "long-command", resize: rng.chance(0.5) }), 1.5],
					[() => ({ kind: "interrupt", afterSec: rng.int(3, 12) }), 1.5],
				])(),
			);
		}
	}
	// One or two idle stretches after any act (before the first prompt the
	// state has no evidence, so idling there would not be scored).
	const idles = rng.chance(0.4) ? 2 : 1;
	for (let i = 0; i < idles; i++) {
		acts.splice(rng.int(1, acts.length), 0, idle());
	}
	return { ...base, sandbox: gated ? "read-only" : "workspace-write", acts };
}

type RunOptions = {
	version: string;
	count: number;
	concurrency: number;
	seed: number;
	runId: string;
	loginHome: string;
	workRoot: string;
	only: string | null;
	dump: boolean;
	scratch: string | null;
	startLoad: number;
	maxLoad: number;
	maxUsed: number;
};

const SIZES: readonly (readonly [readonly [number, number], number])[] = [
	[[120, 40], 0.4],
	[[100, 30], 0.15],
	[[140, 45], 0.15],
	[[80, 24], 0.08],
	[[200, 55], 0.1],
	[[110, 35], 0.12],
];

/**
 * Strings that identify the account (e-mail, account and user ids), read
 * from the login's token claims. Used ONLY to check that a recording does
 * not contain them; never printed, never written anywhere.
 */
function accountStrings(loginHome: string): string[] {
	const out = new Set<string>();
	const visit = (value: unknown, key = "") => {
		if (typeof value === "string") {
			if (/@/.test(value) && value.length < 200) out.add(value);
			if (/(?:account|user)_?id$|^sub$|^email$/i.test(key) && value.length > 5)
				out.add(value);
			// A JWT: look inside its claims too.
			const parts = value.split(".");
			if (parts.length === 3 && parts[1].length > 20) {
				try {
					visit(
						JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")),
					);
				} catch {
					// not a JWT
				}
			}
		} else if (value && typeof value === "object") {
			for (const [k, v] of Object.entries(value)) visit(v, k);
		}
	};
	try {
		visit(JSON.parse(readFileSync(path.join(loginHome, "auth.json"), "utf8")));
	} catch {
		// no login: nothing to leak
	}
	return [...out];
}

function leaksAccount(dir: string, needles: readonly string[]): boolean {
	for (const name of ["session.cast", "events.jsonl", "meta.json"]) {
		const file = path.join(dir, name);
		if (!existsSync(file)) continue;
		const text = readFileSync(file, "utf8");
		if (needles.some((n) => text.includes(n))) return true;
		// Any e-mail address at all is not something a bench repo contains
		// (git identities in the throwaway repos use example.invalid).
		const mails = text.match(/[\w.+-]+@[\w-]+\.[\w.-]+/g) ?? [];
		if (mails.some((m) => !/example\.(?:invalid|com)$|\.(?:js|ts|py)$/.test(m)))
			return true;
	}
	return false;
}

function killHomeProcesses(home: string): void {
	// Newer Codex leaves a per-CODEX_HOME background app-server behind.
	try {
		execFileSync("pkill", ["-9", "-f", home], { stdio: "ignore" });
	} catch {
		// nothing matched
	}
}

async function recordOne(
	opts: RunOptions,
	index: number,
	needles: readonly string[],
): Promise<Record<string, unknown>> {
	const patch = Number(opts.version.split(".")[1] ?? 0);
	const rng = makeRng(opts.seed * 100_003 + index * 7919 + patch * 31 + 5);
	const serial = `${opts.runId}${patch.toString(36)}${index.toString(36)}`;
	const id = `codex-real-${opts.version}-${serial}`;
	const base = path.join(opts.workRoot, id);
	rmSync(base, { recursive: true, force: true });
	const home = path.join(base, "home");
	const repo = makeRepo(path.join(base, "repos"), rng, serial);
	const plan = planSession(rng, repo, opts.only);
	writeCodexHome({
		home,
		repoDir: repo.dir,
		version: opts.version,
		baseUrl: null,
		opts: {
			...DEFAULT_HOME,
			provider: false,
			trustProject: !plan.trustDialog,
			sandbox: plan.sandbox,
			extraToml: [
				`model = "${plan.brokenModel ? "gpt-nonexistent-9" : MODEL}"`,
				'model_reasoning_effort = "low"',
				"check_for_update_on_startup = false",
			].join("\n"),
		},
	});
	copyLogin(opts.loginHome, home);
	const [cols, rows] = rng.weighted(SIZES);
	const meta: RecordOptions["meta"] = {
		id,
		cli: "codex",
		cliVersion: opts.version,
		tier: "real-model",
		repo: repo.name,
		scenario: `${plan.brokenModel ? "broken-model" : plan.sandbox}${plan.trustDialog ? "/trust" : ""}:${plan.acts
			.map((a) =>
				"answer" in a
					? `${a.kind}=${a.answer}`
					: a.kind === "idle"
						? `idle-${a.variant}`
						: a.kind,
			)
			.join(",")}${plan.exitCleanly ? "@quit" : ""}`,
		origin: "phingoo",
	};
	const repoRoot = opts.scratch ?? REPO_ROOT;
	const split = splitOf(meta, loadSplit(REPO_ROOT));
	let failure: string | null = null;
	let control: RecorderControl | null = null;
	let session: CodexRealSession | null = null;
	let peakLoad = 0;
	const startedAt = Date.now();
	let dir = "";
	try {
		dir = await recordSession({
			repoRoot,
			meta,
			command: codexBinary(opts.version),
			args: [],
			cwd: repo.dir,
			cols,
			rows,
			maxSeconds: 900,
			env: { CODEX_HOME: home },
			prepare: async ({ eventsFile }) => ({
				PHINGOO_ATTENTION_EVENTS: eventsFile,
			}),
			drive: async (ctl) => {
				control = ctl;
				let overloaded: number | null = null;
				const loadTimer = setInterval(() => {
					const load = loadavg()[0];
					peakLoad = Math.max(peakLoad, load);
					ctl.event("step", { name: "load", data: { load1: load } });
					if (load > opts.maxLoad) overloaded = load;
				}, 10_000);
				try {
					session = new CodexRealSession(ctl, rng, plan, home, opts.dump);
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
	} finally {
		const exitDeadline = Date.now() + 15_000;
		while (
			control !== null &&
			!(control as RecorderControl).exited &&
			Date.now() < exitDeadline
		) {
			await new Promise((r) => setTimeout(r, 200));
		}
		killHomeProcesses(home);
		// Takes the copied login with it.
		rmSync(base, { recursive: true, force: true, maxRetries: 5 });
	}
	const limits = (session as CodexRealSession | null)?.limits ?? {
		usedPercent: null,
		reached: null,
	};
	if (failure === null && leaksAccount(dir, needles)) {
		// Never keep a recording that shows who the account belongs to.
		rmSync(dir, { recursive: true, force: true });
		return {
			id,
			version: opts.version,
			split,
			ok: false,
			failure: "recording showed account details: deleted",
			scenario: meta.scenario,
			limits,
		};
	}
	if (failure !== null) {
		// The driver lost track of the truth: not ground truth, so it does
		// not enter the benchmark. Corpus-bound rejects are kept outside the
		// repo for debugging the DRIVER; held-out ones are deleted unseen.
		if (split === "corpus" && !leaksAccount(dir, needles)) {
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
		// Only the first line: no screen text of a held-out session.
		failure: failure === null ? null : String(failure).split("\n")[0],
		scenario: meta.scenario,
		seconds: Math.round((Date.now() - startedAt) / 1000),
		peakLoad: Math.round(peakLoad * 10) / 10,
		limits,
		notes: (session as CodexRealSession | null)?.notes ?? [],
	};
}

function arg(name: string, fallback: string | null = null): string | null {
	const i = process.argv.indexOf(`--${name}`);
	return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback;
}

async function main(): Promise<void> {
	const version = arg("cli-version");
	if (!version) throw new Error("--cli-version <x.y.z> is required");
	const loginHome = arg("login-home") ?? process.env.PHINGOO_CODEX_LOGIN_HOME;
	if (!loginHome || !existsSync(path.join(loginHome, "auth.json"))) {
		throw new Error(
			"--login-home / PHINGOO_CODEX_LOGIN_HOME must be a signed-in CODEX_HOME",
		);
	}
	if (!loadHookTrust(version)) {
		throw new Error(
			`codex ${version}: no hook trust hashes; record one scripted "hooks-review" session first (drivers/codex.ts)`,
		);
	}
	const opts: RunOptions = {
		version,
		count: Number(arg("count", "1")),
		// A subscription, not a metered key: never more than two at once.
		concurrency: Math.min(2, Number(arg("concurrency", "2"))),
		seed: Number(arg("seed", String(Date.now() % 100_000))),
		runId: arg("run") ?? Date.now().toString(36).slice(-5),
		loginHome,
		workRoot: arg("work-root") ?? path.join(WORK_ROOT, "real"),
		only: arg("only"),
		dump: process.argv.includes("--dump"),
		scratch: arg("scratch"),
		startLoad: Number(arg("start-load", "4")),
		maxLoad: Number(arg("max-load", "8")),
		maxUsed: Number(arg("max-used", "30")),
	};
	const needles = accountStrings(loginHome);
	process.on("uncaughtException", (err) => {
		console.error(`uncaught: ${String(err)}`);
	});
	mkdirSync(opts.workRoot, { recursive: true });
	const logFile = path.join(opts.workRoot, "runs.jsonl");
	let next = 0;
	let ok = 0;
	let failed = 0;
	let stop: string | null = null;
	const worker = async () => {
		for (;;) {
			if (stop) return;
			const index = next++;
			if (index >= opts.count) return;
			while (loadavg()[0] > opts.startLoad) {
				await new Promise((r) => setTimeout(r, 5000 + Math.random() * 5000));
			}
			let result: Record<string, unknown>;
			try {
				result = await recordOne(opts, index, needles);
			} catch (err) {
				result = {
					index,
					version,
					ok: false,
					failure: `runner: ${String(err).split("\n")[0]}`,
				};
			}
			if (result.ok) ok++;
			else failed++;
			appendFileSync(
				logFile,
				`${JSON.stringify({ at: Date.now(), ...result })}\n`,
			);
			const limits = result.limits as
				| { usedPercent: number | null; reached: string | null }
				| undefined;
			console.log(
				`[${ok + failed}/${opts.count}] ${result.id} ${result.split} ${result.ok ? "ok" : `REJECTED: ${result.failure}`} (${result.seconds}s) used=${limits?.usedPercent ?? "?"}% ${result.scenario}`,
			);
			if (limits?.reached) stop = `rate limit reached (${limits.reached})`;
			else if ((limits?.usedPercent ?? 0) >= opts.maxUsed) {
				stop = `usage window at ${limits?.usedPercent}% (--max-used ${opts.maxUsed})`;
			} else if (/rate limit|usage limit/i.test(String(result.failure ?? ""))) {
				stop = String(result.failure);
			}
		}
	};
	await Promise.all(Array.from({ length: opts.concurrency }, worker));
	console.log(
		`done: ${ok} recorded, ${failed} rejected (run ${opts.runId})${stop ? ` STOPPED: ${stop}` : ""}`,
	);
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
