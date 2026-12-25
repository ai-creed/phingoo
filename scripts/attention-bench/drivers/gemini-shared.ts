// Shared recording driver for Gemini CLI and its fork Qwen Code
// (`scripted-model` and `no-login` tiers). The REAL CLI binary runs in a pty
// against a scripted model server; ground-truth labels come from
//   - the model server (request arrived, final/gated/fatal response sent),
//   - the CLI's own hooks (turn start/end, permission request),
//   - the driver's keystrokes (submit, approve, decline, Esc),
// never from the screen, except where a basis says `screen.` (dialogs the
// CLI shows before any hook can fire: trust, sign-in).
import { execFileSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { SessionEvent, SessionTier } from "../lib/format.js";
import { type RecorderControl, recordSession } from "../lib/recorder.js";
import { fnv1a } from "../lib/split.js";
import type {
	MockModelEvent,
	MockScenario,
	MockServer,
	MockServerOptions,
	MockStep,
} from "../mock-llm/scenario.js";

export type LabelState = "working" | "waiting" | "done" | "failed" | "unknown";

export type ToolNames = {
	shell: string;
	write: string;
	edit: string;
	read: string;
	list: string;
};

export type HookLabel = { state: LabelState; basis: string } | null;

/** Everything that differs between the two CLIs. */
export type CliProfile = {
	cli: "gemini" | "qwen";
	binary(version: string): string;
	/** Settings directory under $HOME. */
	dotDir: string;
	tools: ToolNames;
	/** Bytes that mean "Escape" to this CLI when typed into a bare pty. */
	escKey: string;
	startMock(opts: MockServerOptions): Promise<MockServer>;
	env(mockOrigin: string): Record<string, string>;
	/** Extra keys for the scripted scenario (aux-request detection). */
	scenarioExtras?: Partial<MockScenario>;
	settings(opts: SettingsOptions): Record<string, unknown>;
	hookEvents: readonly string[];
	/** Label implied by one of the CLI's own hook events, if any. */
	hookLabel(
		name: string,
		data: Record<string, unknown>,
		turn: { failed: boolean },
	): HookLabel;
	/** Tool-call args in this CLI's schema. */
	args: {
		shell(command: string, description: string): Record<string, unknown>;
		write(file: string, content: string): Record<string, unknown>;
		edit(file: string, before: string, after: string): Record<string, unknown>;
		read(file: string): Record<string, unknown>;
		list(dir: string): Record<string, unknown>;
	};
	/** Screen text that means the input prompt is up (driving only). */
	readyPattern: RegExp;
	extraArgs?: string[];
};

export type SettingsOptions = {
	auth: boolean;
	folderTrust: boolean;
	hooks: Record<string, unknown> | null;
	/** Show the CLI's own "Executing hook" indicator. */
	hookNotifications: boolean;
	extra?: Record<string, unknown>;
};

export type ScenarioEnv = {
	repo: string;
	t: ToolNames;
	a: CliProfile["args"];
	rng: Rng;
	cli: "gemini" | "qwen";
};

export type Scenario = {
	name: string;
	/** Relative share when sessions are drawn at random. */
	weight: number;
	tier?: SessionTier;
	/** "required": labels need hooks; "none": record without; default: either. */
	hooks?: "required" | "none";
	clis?: readonly ("gemini" | "qwen")[];
	auth?: boolean;
	folderTrust?: boolean;
	args?: string[];
	settings?: Record<string, unknown>;
	maxSeconds?: number;
	steps(env: ScenarioEnv): MockStep[];
	run(s: Session): Promise<void>;
};

export type Rng = {
	next(): number;
	int(min: number, max: number): number;
	pick<T>(items: readonly T[]): T;
	chance(p: number): boolean;
};

export function makeRng(seed: number): Rng {
	let a = seed >>> 0;
	const next = () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	return {
		next,
		int: (min, max) => min + Math.floor(next() * (max - min + 1)),
		pick: (items) => items[Math.floor(next() * items.length)],
		chance: (p) => next() < p,
	};
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, "../../..");
export const HOOK_SCRIPT = path.join(HERE, "gemini-hook.mjs");
export const SCRATCH =
	process.env.PHINGOO_BENCH_SCRATCH ??
	"/tmp/claude-0/s/559388172298/scratchpad";

const ADJECTIVES =
	"amber brisk calm dusty eager faint glossy hollow ivory jolly keen lucid mellow nimble opal plucky quiet rustic sunny tidy umber vivid witty young zesty".split(
		" ",
	);
const NOUNS =
	"anchor beacon cedar delta ember fjord garnet harbor inlet jetty kiln lagoon meadow nectar orchard prairie quarry reef summit tundra valley willow yarrow zephyr".split(
		" ",
	);

/** Throwaway repository names; the name alone decides corpus vs held-out. */
export function repoName(cli: string, rng: Rng): string {
	const kind = rng.pick(["api", "web", "cli", "lib", "svc", "app"]);
	return `${cli.slice(0, 1)}-${rng.pick(ADJECTIVES)}-${rng.pick(NOUNS)}-${kind}`;
}

export function makeRepo(dir: string, rng: Rng): void {
	mkdirSync(path.join(dir, "src"), { recursive: true });
	const name = path.basename(dir);
	writeFileSync(
		path.join(dir, "README.md"),
		`# ${name}\n\nThrowaway repository created by the Phingoo attention benchmark.\n`,
	);
	writeFileSync(
		path.join(dir, "package.json"),
		`${JSON.stringify({ name, version: "0.1.0", scripts: { test: "node src/check.js" } }, null, 2)}\n`,
	);
	writeFileSync(
		path.join(dir, "src", "config.ts"),
		`export const retries = ${rng.int(1, 5)};\nexport const timeoutMs = ${rng.int(1, 9) * 1000};\nexport const region = "eu-west-${rng.int(1, 3)}";\n`,
	);
	writeFileSync(
		path.join(dir, "src", "check.js"),
		`console.log("checks passed: ${rng.int(3, 40)}");\n`,
	);
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: dir, stdio: "ignore" });
	git("init", "-q");
	git("add", ".");
	git(
		"-c",
		"user.email=bench@phingoo.invalid",
		"-c",
		"user.name=bench",
		"commit",
		"-qm",
		"init",
	);
}

export function hookSettings(
	events: readonly string[],
): Record<string, unknown> {
	const hooks: Record<string, unknown> = {};
	for (const event of events) {
		hooks[event] = [
			{
				matcher: "*",
				hooks: [
					{
						type: "command",
						name: "phingoo-attention",
						command: `node ${JSON.stringify(HOOK_SCRIPT)} ${event}`,
					},
				],
			},
		];
	}
	return hooks;
}

export class Session {
	private current: LabelState = "unknown";
	private stateWaiters: { state: LabelState; resolve: () => void }[] = [];
	private offset = 0;
	private partial = "";
	private timer: ReturnType<typeof setInterval> | null = null;
	private turnFailed = false;
	private hookNames: string[] = [];
	/** Hook-derived labels can be switched off for forced-dialog scenarios. */
	hookLabels = true;

	constructor(
		readonly ctl: RecorderControl,
		readonly mock: MockServer,
		readonly p: CliProfile,
		readonly version: string,
		readonly repo: string,
		readonly rng: Rng,
		readonly hooks: boolean,
	) {
		mock.onEvent((e) => this.onModel(e));
		this.timer = setInterval(() => this.pollHooks(), 40);
	}

	stop(): void {
		if (this.timer) clearInterval(this.timer);
		this.timer = null;
	}

	state(): LabelState {
		return this.current;
	}

	label(state: LabelState, basis: string): void {
		this.ctl.event("label", { state, basis });
		this.current = state;
		for (const w of [...this.stateWaiters]) {
			if (w.state === state) {
				this.stateWaiters.splice(this.stateWaiters.indexOf(w), 1);
				w.resolve();
			}
		}
	}

	/** Resolve once the LABELLED state is `state` (now or later). */
	waitState(state: LabelState, timeoutMs: number): Promise<void> {
		if (this.current === state) return Promise.resolve();
		return new Promise((resolve, reject) => {
			const timer = setTimeout(
				() =>
					reject(
						new Error(
							`label "${state}" not reached in ${timeoutMs} ms (at "${this.current}")`,
						),
					),
				timeoutMs,
			);
			this.stateWaiters.push({
				state,
				resolve: () => {
					clearTimeout(timer);
					resolve();
				},
			});
		});
	}

	sawHook(name: string): boolean {
		return this.hookNames.includes(name);
	}

	private onModel(e: MockModelEvent): void {
		const d = e.data;
		if (d.aux) return;
		if (e.name === "request") {
			this.label("working", "model.request-received");
		} else if (e.name === "response-end" && !d.aborted) {
			// The server finishing its stream is not yet the CLI finishing its
			// turn (it can lag by seconds on a loaded machine), so with hooks on
			// the CLI's own turn-end hook sets "done" instead.
			if (d.tag === "final" && !this.hooks) {
				this.label("done", "model.final-response-end");
			}
			// With hooks on, the CLI's own permission hook is the better
			// witness that a dialog is really up.
			if (d.tag === "gated" && !this.hooks) {
				this.label("waiting", "model.sent-gated-tool-call");
			}
		} else if (e.name === "error") {
			if (d.tag === "fatal") {
				this.turnFailed = true;
				this.label("failed", "model.sent-fatal-error");
			}
			if (d.tag === "quota-dialog") {
				this.label("waiting", "model.sent-quota-error");
			}
		}
	}

	private pollHooks(): void {
		let size = 0;
		try {
			size = statSync(this.ctl.eventsFile).size;
		} catch {
			return;
		}
		if (size <= this.offset) return;
		const text = readFileSync(this.ctl.eventsFile, "utf8");
		const fresh = this.partial + text.slice(this.offset);
		this.offset = text.length;
		const lines = fresh.split("\n");
		this.partial = lines.pop() ?? "";
		for (const line of lines) {
			if (!line.includes('"kind":"hook"')) continue;
			let event: SessionEvent;
			try {
				event = JSON.parse(line) as SessionEvent;
			} catch {
				continue;
			}
			if (event.kind !== "hook") continue;
			this.hookNames.push(event.name);
			if (!this.hookLabels) continue;
			const data = (event.data ?? {}) as Record<string, unknown>;
			const l = this.p.hookLabel(event.name, data, {
				failed: this.turnFailed,
			});
			if (l) this.label(l.state, l.basis);
		}
	}

	sleep(ms: number): Promise<void> {
		return this.ctl.sleep(ms);
	}

	/** Wait for the CLI's input prompt after launch. */
	async startup(): Promise<void> {
		if (this.hooks) {
			// SessionStart hook -> "done" label (see hookLabel).
			await this.waitState("done", 150_000);
			await this.sleep(this.rng.int(1200, 2500));
		} else {
			await this.ctl.waitFor(this.p.readyPattern, 150_000);
			await this.sleep(this.rng.int(1200, 2500));
		}
	}

	async type(text: string): Promise<void> {
		// A few keystrokes at a time, like a person (and so the CLI does not
		// treat it as a paste).
		for (let i = 0; i < text.length; i += 4) {
			this.ctl.send(text.slice(i, i + 4));
			await this.sleep(this.rng.int(15, 45));
		}
	}

	async submit(text: string): Promise<void> {
		await this.type(text);
		await this.sleep(this.rng.int(250, 600));
		this.turnFailed = false;
		this.ctl.send("\r");
		this.label("working", "driver.submit-prompt");
	}

	/** Answer the open dialog with its Nth option (1 = the default). */
	async choose(option: number, then: LabelState, basis: string): Promise<void> {
		for (let i = 1; i < option; i++) {
			this.ctl.send("\x1b[B");
			await this.sleep(this.rng.int(150, 350));
		}
		this.ctl.send("\r");
		this.label(then, basis);
	}

	/** The current turn is known to end in failure (hooks then say "failed"). */
	failTurn(): void {
		this.turnFailed = true;
	}

	approve(option = 1): Promise<void> {
		return this.choose(option, "working", "driver.approved-tool");
	}

	/** Decline the open dialog with Escape; the turn ends. */
	decline(): void {
		this.ctl.send(this.p.escKey);
		this.label("done", "driver.declined-tool");
	}

	/** Escape while the model is working: the turn is cancelled. */
	cancel(): void {
		this.ctl.send(this.p.escKey);
		this.label("done", "driver.pressed-esc");
	}

	/** Mock events so far, for assertions about what the CLI did. */
	mainRequests(): number {
		return this.mock.events.filter((e) => e.name === "request" && !e.data.aux)
			.length;
	}

	/**
	 * A permission dialog is up (label "waiting"). Look at it for a human
	 * amount of time and check the CLI really is blocked: no model request
	 * may arrive while we wait.
	 */
	async dwellOnDialog(minMs = 2000, maxMs = 20_000): Promise<void> {
		await this.waitState("waiting", 90_000);
		const before = this.mainRequests();
		await this.sleep(this.rng.int(minMs, maxMs));
		if (this.mainRequests() !== before || this.current !== "waiting") {
			throw new Error("tool call was not gated: the CLI moved on by itself");
		}
	}

	async idle(minSec: number, maxSec: number): Promise<void> {
		await this.sleep(this.rng.int(minSec * 1000, maxSec * 1000));
	}

	end(): void {
		if (!this.ctl.exited) this.label("unknown", "driver.end");
	}
}

/** Copy terminal titles and state OSCs from the cast into events.jsonl. */
export function logTerminalSignals(dir: string): void {
	const castFile = path.join(dir, "session.cast");
	const eventsFile = path.join(dir, "events.jsonl");
	const metaFile = path.join(dir, "meta.json");
	if (!existsSync(castFile) || !existsSync(metaFile)) return;
	const meta = JSON.parse(readFileSync(metaFile, "utf8")) as {
		startedAtMs: number;
	};
	const extra: SessionEvent[] = [];
	let lastTitle: string | null = null;
	for (const line of readFileSync(castFile, "utf8").split("\n").slice(1)) {
		if (!line) continue;
		const [t, kind, data] = JSON.parse(line) as [number, string, string];
		if (kind !== "o" || !data.includes("\x1b]")) continue;
		const ts = Math.round(meta.startedAtMs + t * 1000);
		// OSC: ESC ] <code> ; <text> terminated by BEL or ESC \.
		for (const part of data.split("\x1b]").slice(1)) {
			const bel = part.indexOf("\x07");
			const esc = part.indexOf("\x1b");
			const ends = [bel, esc].filter((n) => n >= 0);
			if (ends.length === 0) continue;
			const m = /^(\d+);(.*)$/s.exec(part.slice(0, Math.min(...ends)));
			if (!m) continue;
			const code = Number(m[1]);
			if (code === 0 || code === 2) {
				const title = m[2].trim();
				if (title === lastTitle) continue;
				lastTitle = title;
				extra.push({
					ts,
					kind: "driver",
					name: "terminal-title",
					data: { title },
				});
			} else if (code === 9 || code === 777 || code === 7501 || code === 99) {
				extra.push({
					ts,
					kind: "driver",
					name: "terminal-osc",
					data: { code, text: m[2] },
				});
			}
		}
	}
	if (extra.length === 0) return;
	const events = readFileSync(eventsFile, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((l, i) => ({ e: JSON.parse(l) as SessionEvent, i }));
	const merged = [
		...events,
		...extra.map((e, i) => ({ e, i: events.length + i })),
	].sort((x, y) => x.e.ts - y.e.ts || x.i - y.i);
	const tmp = `${eventsFile}.tmp`;
	writeFileSync(tmp, `${merged.map((m) => JSON.stringify(m.e)).join("\n")}\n`);
	renameSync(tmp, eventsFile);
}

export type RunRequest = {
	profile: CliProfile;
	version: string;
	scenario: Scenario;
	seed: number;
	/** Force hooks on/off; default is drawn from the seed. */
	hooks?: boolean;
	cols?: number;
	rows?: number;
};

export type RunResult = {
	dir: string;
	id: string;
	ok: boolean;
	error: string | null;
	seconds: number;
};

const SIZES: readonly [number, number][] = [
	[120, 40],
	[100, 30],
	[140, 45],
	[80, 24],
	[160, 50],
];

export async function runSession(req: RunRequest): Promise<RunResult> {
	const { profile: p, version, scenario } = req;
	const id = `${scenario.name}-${req.seed.toString(36)}`;
	const rng = makeRng(fnv1a(`${p.cli}/${version}/${id}`));
	const hooks =
		scenario.hooks === "required"
			? true
			: scenario.hooks === "none"
				? false
				: (req.hooks ?? rng.chance(0.85));
	const repo = repoName(p.cli, rng);
	const work = path.join(SCRATCH, "attention-work", p.cli, version, id);
	const home = path.join(work, "home");
	const repoDir = path.join(work, repo);
	mkdirSync(path.join(home, p.dotDir), { recursive: true });
	makeRepo(repoDir, rng);
	const [cols, rows] =
		req.cols && req.rows ? [req.cols, req.rows] : rng.pick(SIZES);
	writeFileSync(
		path.join(home, p.dotDir, "settings.json"),
		JSON.stringify(
			p.settings({
				auth: scenario.auth ?? true,
				folderTrust: scenario.folderTrust ?? false,
				hooks: hooks ? hookSettings(p.hookEvents) : null,
				hookNotifications: rng.chance(0.5),
				extra: scenario.settings,
			}),
			null,
			2,
		),
	);

	let mock: MockServer | null = null;
	let session: Session | null = null;
	const started = Date.now();
	const dir = await recordSession({
		repoRoot: REPO_ROOT,
		meta: {
			id,
			cli: p.cli,
			cliVersion: version,
			tier: scenario.tier ?? "scripted-model",
			repo,
			scenario: scenario.name,
			origin: "phingoo",
		},
		command: p.binary(version),
		args: [...(p.extraArgs ?? []), ...(scenario.args ?? [])],
		cwd: repoDir,
		cols,
		rows,
		maxSeconds: scenario.maxSeconds ?? 420,
		async prepare({ eventsFile }) {
			mock = await p.startMock({
				scenario: {
					...p.scenarioExtras,
					steps: scenario.steps({
						repo: repoDir,
						t: p.tools,
						a: p.args,
						rng,
						cli: p.cli,
					}),
					fallback: { text: "Done.", tag: "final" },
				},
				eventsFile,
			});
			const env: Record<string, string> = {
				HOME: home,
				NO_PROXY: "127.0.0.1,localhost",
				no_proxy: "127.0.0.1,localhost",
				PHINGOO_BENCH_EVENTS: eventsFile,
				// Never let a stray real key reach the scripted server's place.
				GEMINI_API_KEY: "",
				GOOGLE_API_KEY: "",
				OPENAI_API_KEY: "",
				ANTHROPIC_API_KEY: "",
				...(scenario.auth === false ? {} : p.env(mock.origin)),
			};
			return env;
		},
		async drive(ctl) {
			if (!mock) throw new Error("mock server did not start");
			session = new Session(ctl, mock, p, version, repoDir, rng, hooks);
			try {
				await scenario.run(session);
				session.end();
			} catch (err) {
				// The truth is not known past a driver failure.
				ctl.event("label", { state: "unknown", basis: "driver.error" });
				throw err;
			} finally {
				session.stop();
			}
		},
	});
	await (mock as MockServer | null)?.close();
	logTerminalSignals(dir);
	const errorFile = path.join(dir, "DRIVER_ERROR.txt");
	const error = existsSync(errorFile) ? readFileSync(errorFile, "utf8") : null;
	if (error !== null) {
		// A session whose driver lost track of the truth is not benchmark
		// material: park it outside the corpus (and count it in the report).
		const parked = path.join(SCRATCH, "attention-failed", p.cli, version, id);
		rmSync(parked, { recursive: true, force: true });
		mkdirSync(path.dirname(parked), { recursive: true });
		cpSync(dir, parked, { recursive: true });
		rmSync(dir, { recursive: true, force: true });
		return {
			dir: parked,
			id,
			ok: false,
			error,
			seconds: (Date.now() - started) / 1000,
		};
	}
	return {
		dir,
		id,
		ok: error === null,
		error,
		seconds: (Date.now() - started) / 1000,
	};
}

/** Weighted draw of `count` scenarios for one CLI. */
export function drawScenarios(
	all: readonly Scenario[],
	cli: "gemini" | "qwen",
	count: number,
	rng: Rng,
): Scenario[] {
	const pool = all.filter((s) => !s.clis || s.clis.includes(cli));
	const out: Scenario[] = [];
	// One of each first, so every scenario is covered, then weighted draws.
	for (const s of pool) if (out.length < count) out.push(s);
	const total = pool.reduce((sum, s) => sum + s.weight, 0);
	while (out.length < count) {
		let r = rng.next() * total;
		for (const s of pool) {
			r -= s.weight;
			if (r <= 0) {
				out.push(s);
				break;
			}
		}
	}
	return out;
}

export function parseArgs(argv: string[]): Record<string, string> {
	const out: Record<string, string> = {};
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (!a.startsWith("--")) continue;
		const next = argv[i + 1];
		if (next === undefined || next.startsWith("--")) out[a.slice(2)] = "true";
		else out[a.slice(2)] = argv[++i];
	}
	return out;
}

/** CLI entry shared by `drivers/gemini.ts` and `drivers/qwen.ts`. */
export async function mainFor(
	profile: CliProfile,
	scenarios: readonly Scenario[],
	defaultVersions: readonly string[],
): Promise<void> {
	const args = parseArgs(process.argv.slice(2));
	const versions = (args.versions ?? defaultVersions.join(","))
		.split(",")
		.filter(Boolean);
	const count = Number(args.count ?? 4);
	const concurrency = Number(args.concurrency ?? 3);
	const baseSeed = Number(args.seed ?? Date.now() % 1_000_000);
	const only = args.scenario?.split(",");
	const jobs: RunRequest[] = [];
	for (const version of versions) {
		const rng = makeRng(fnv1a(`${profile.cli}/${version}/${baseSeed}`));
		const picked = only
			? Array.from({ length: count }, (_, i) => {
					const s = scenarios.find((x) => x.name === only[i % only.length]);
					if (!s) throw new Error(`unknown scenario ${only[i % only.length]}`);
					return s;
				})
			: drawScenarios(scenarios, profile.cli, count, rng);
		picked.forEach((scenario, i) => {
			jobs.push({
				profile,
				version,
				scenario,
				seed: baseSeed + i,
				hooks: args.hooks === undefined ? undefined : args.hooks !== "false",
			});
		});
	}
	// Longest sessions first would starve the short ones; shuffle instead.
	const order = makeRng(baseSeed);
	jobs.sort(() => order.next() - 0.5);
	let next = 0;
	let failed = 0;
	const worker = async () => {
		for (;;) {
			const job = jobs[next++];
			if (!job) return;
			try {
				const r = await runSession(job);
				if (!r.ok) failed++;
				const where = args.quiet ? "" : ` ${path.relative(REPO_ROOT, r.dir)}`;
				console.log(
					`${r.ok ? "ok  " : "FAIL"} ${profile.cli}@${job.version} ${r.id} ${r.seconds.toFixed(0)}s${where}${r.error ? `\n     ${r.error.split("\n")[0]}` : ""}`,
				);
			} catch (err) {
				failed++;
				console.log(
					`CRASH ${profile.cli}@${job.version} ${job.scenario.name}: ${String(err)}`,
				);
			}
		}
	};
	await Promise.all(Array.from({ length: concurrency }, worker));
	console.log(`recorded ${jobs.length - failed}/${jobs.length} sessions`);
	process.exit(0);
}
