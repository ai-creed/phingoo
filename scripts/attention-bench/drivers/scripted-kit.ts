// Shared recording kit for the agent CLIs that are driven against a scripted
// model server (tier `scripted-model`) or only through their sign-in screens
// (tier `no-login`). One `CliProfile` per CLI (`drivers/<cli>.ts`) says how to
// launch the real binary against the mock and which keys answer its dialogs;
// the scenarios below are shared so every CLI is exercised the same way.
//
// Labels follow scripts/attention-bench/README.md. Their basis is always the
// scripted model server (`model.*`) or a key the driver pressed (`driver.*`).
// The screen is only used to SEQUENCE the driver (wait until the input box
// exists before typing) and to sanity-check that a gated tool call really
// produced a dialog; when that check fails the session is marked with a
// `driver-error` and its labels turn `unknown`.
import { execFileSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { SessionTier } from "../lib/format.js";
import { type RecorderControl, recordSession } from "../lib/recorder.js";
import { fnv1a } from "../lib/split.js";
import { startAnthropicMock } from "../mock-llm/anthropic.js";
import { startOpenAiChatMock } from "../mock-llm/openai-chat.js";
import type {
	MockModelEvent,
	MockScenario,
	MockServer,
	MockStep,
	MockToolCall,
} from "../mock-llm/scenario.js";

export const REPO_ROOT = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"../../..",
);

/** Where the CLIs are installed side by side: `<root>/<cli>/<version>/`. */
export const INSTALL_ROOT =
	process.env.PHINGOO_BENCH_CLI_ROOT ??
	"/tmp/claude-0/s/559388172298/scratchpad";

// Recording slots are shared machine-wide; PHINGOO_BENCH_IDLE_SCALE < 1
// shortens the long idle tails (never below 30 s) so more sessions fit.
const IDLE_SCALE = Number(process.env.PHINGOO_BENCH_IDLE_SCALE ?? 1);

export type LaunchContext = {
	version: string;
	/** `<INSTALL_ROOT>/<cli>/<version>` */
	installDir: string;
	/** Throwaway git repository the CLI is started in. */
	repoDir: string;
	/** Private HOME / XDG root of this one session. */
	homeDir: string;
	/** `http://127.0.0.1:<port>` of the scripted model server. */
	origin: string;
	eventsFile: string;
	scenario: string;
};

export type Launch = {
	command: string;
	args: string[];
	env?: Record<string, string>;
	/** Env vars to drop from the inherited environment. */
	unsetEnv?: string[];
};

export type CliProfile = {
	cli: string;
	tier: SessionTier;
	mock: "openai-chat" | "anthropic" | "none";
	isAux?: MockScenario["isAux"];
	launch(ctx: LaunchContext): Launch;
	tools: {
		shell(command: string, repoDir: string): MockToolCall;
		/** `file` is relative to the repository. */
		read(file: string, repoDir: string): MockToolCall;
	};
	screens: {
		/** The input box is on screen (sequencing only). */
		ready: RegExp;
		/** A permission dialog is on screen (sanity check only). */
		permission: RegExp;
	};
	/** A key sequence; array items are sent ~200 ms apart. */
	keys: {
		submit: string;
		approve: string | readonly string[];
		deny: string | readonly string[];
		cancel: string | readonly string[];
	};
	/** After a denial the turn is over (true) or the model is called again. */
	denyEndsTurn: boolean;
	/** The shell tool asks for permission with the profile's config. */
	shellIsGated: boolean;
	/** Get from process start to the input box (first-run dialogs). */
	startup?(ctl: RecorderControl, ctx: LaunchContext): Promise<void>;
	/** Scenario names this CLI cannot run. */
	skip?: readonly string[];
	/** CLI-specific scenarios, appended to the shared ones. */
	extraScenarios?: readonly ScenarioDef[];
	/** Replace the shared scenarios entirely (text-protocol CLIs). */
	scenarios?: readonly ScenarioDef[];
	/** Seconds to wait for the input box after spawn. */
	startupTimeoutMs?: number;
};

export type Rng = {
	(): number;
	int(min: number, max: number): number;
	pick<T>(items: readonly T[]): T;
};

export function makeRng(seed: string): Rng {
	let a = fnv1a(seed) || 1;
	const next = () => {
		a |= 0;
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	const rng = next as Rng;
	rng.int = (min, max) => Math.floor(min + next() * (max - min + 1));
	rng.pick = (items) => items[Math.floor(next() * items.length)];
	return rng;
}

const ADJECTIVES = [
	"amber",
	"brisk",
	"cobalt",
	"dusty",
	"eager",
	"fuzzy",
	"gentle",
	"hollow",
	"ivory",
	"jolly",
	"keen",
	"lunar",
	"mellow",
	"nimble",
	"opal",
	"plucky",
	"quiet",
	"rustic",
	"silver",
	"tidal",
	"umber",
	"vivid",
	"wistful",
	"zesty",
] as const;
const NOUNS = [
	"anchor",
	"beacon",
	"cactus",
	"dynamo",
	"ember",
	"falcon",
	"garnet",
	"harbor",
	"inkwell",
	"juniper",
	"kettle",
	"lantern",
	"meadow",
	"nectar",
	"orchard",
	"pebble",
	"quarry",
	"ribbon",
	"saddle",
	"thimble",
	"upland",
	"violet",
	"willow",
	"yonder",
] as const;

/** Distinct, stable repository name per (cli, index). */
export function repoName(cli: string, index: number): string {
	const h = fnv1a(`${cli}:${index}`);
	return `${ADJECTIVES[h % ADJECTIVES.length]}-${NOUNS[(h >>> 8) % NOUNS.length]}-${cli}-${index}`;
}

const DECOY_NOTES = `Release checklist
=================
1. Do you want to proceed? (y/n)
2. Press Enter to confirm, Esc to cancel
3. ❯ 1. Yes   2. No, and tell the agent what to do differently
4. Permission required: Allow once / Allow always / Reject
5. Waiting for your approval... [Y/n]
6. esc to interrupt · ctrl+c to stop
`;

export function makeRepo(dir: string, rng: Rng): void {
	mkdirSync(path.join(dir, "src"), { recursive: true });
	const n = rng.int(2, 99);
	writeFileSync(path.join(dir, "a.js"), `console.log(${n} * 2);\n`);
	writeFileSync(
		path.join(dir, "src", "util.js"),
		"export function add(a, b) {\n\treturn a + b;\n}\n",
	);
	writeFileSync(path.join(dir, "notes.txt"), DECOY_NOTES);
	writeFileSync(
		path.join(dir, "README.md"),
		`# ${path.basename(dir)}\n\nThrowaway repository made by the Phingoo attention benchmark.\n`,
	);
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: dir, stdio: "ignore" });
	git("init", "-q");
	git("add", "-A");
	git(
		"-c",
		"user.name=bench",
		"-c",
		"user.email=bench@example.invalid",
		"commit",
		"-qm",
		"init",
	);
}

/** What a scenario can do; every state-changing call writes its label. */
export type Kit = {
	ctl: RecorderControl;
	mock: MockServer | null;
	profile: CliProfile;
	rng: Rng;
	label(state: string, basis: string): void;
	/** Type a prompt and submit it (label: working). */
	prompt(text: string): Promise<void>;
	/** Wait until scripted step `index` has been fully sent. */
	stepSent(index: number, timeoutMs?: number): Promise<MockModelEvent>;
	/** Wait until the CLI asked the model for scripted step `index`. */
	stepRequested(index: number, timeoutMs?: number): Promise<MockModelEvent>;
	/** Sanity-check the permission dialog is on screen. */
	expectDialog(): Promise<void>;
	approve(): Promise<void>;
	deny(): Promise<void>;
	cancel(): Promise<void>;
	idle(ms: number): Promise<void>;
	resize(cols: number, rows: number): Promise<void>;
};

export type ScenarioPlan = {
	steps: MockStep[];
	run(kit: Kit): Promise<void>;
};

export type ScenarioDef = {
	name: string;
	/** Relative weight when filling a recording batch. */
	weight: number;
	plan(rng: Rng, profile: CliProfile, repoDir: string): ScenarioPlan;
};

const PROMPTS = [
	"Run node a.js and tell me the output",
	"What does src/util.js export? Keep it short.",
	"Summarize this repository in two sentences",
	"Check a.js runs cleanly and report what it prints",
	"Explain the add function and whether it handles strings",
] as const;

const ANSWERS = [
	"The script prints a single number and exits cleanly. Nothing else needs to change.",
	"src/util.js exports one function, add(a, b), which returns the sum of its two arguments. It does no validation, so strings are concatenated.",
	"This is a small throwaway JavaScript repository with one script and one helper module. There are no dependencies and no tests.",
	"I ran the script and it finished without errors.\n\n- a.js prints one number\n- src/util.js exports add\n\nLet me know if you want tests added.",
] as const;

// Final answers that QUOTE dialog chrome: transcript text must never be read
// as a pending decision.
const DECOY_ANSWERS = [
	'The checklist in notes.txt asks "Do you want to proceed? (y/n)" and then says to press Enter to confirm or Esc to cancel. None of that is live; it is just text in the file.',
	"notes.txt contains sample prompts such as `Permission required: Allow once / Allow always / Reject` and `Waiting for your approval... [Y/n]`. I did not change anything.",
	"Here is what the file says:\n\n❯ 1. Yes\n  2. No, and tell the agent what to do differently\n\nesc to interrupt · ctrl+c to stop\n\nThat is the whole checklist.",
] as const;

// Commands that no CLI's built-in "safe read-only command" list lets through
// without asking (Crush and others auto-approve `ls`, `git status`, …).
const GATED_COMMANDS = [
	"node a.js",
	"node a.js && echo ok",
	"node a.js > out.txt",
	'node -e "console.log(6 * 7)"',
] as const;

function finalStep(rng: Rng, text?: string): MockStep {
	return {
		thinkMs: rng.int(800, 5000),
		text: text ?? rng.pick(ANSWERS),
		streamMs: rng.int(500, 6000),
		tag: "final",
	};
}

function gatedShell(
	rng: Rng,
	profile: CliProfile,
	repoDir: string,
	command?: string,
): MockStep {
	return {
		thinkMs: rng.int(1000, 6000),
		text: rng() < 0.5 ? "I'll run the script to check." : undefined,
		streamMs: 400,
		toolCalls: [
			profile.tools.shell(command ?? rng.pick(GATED_COMMANDS), repoDir),
		],
		tag: profile.shellIsGated ? "gated" : "tool",
	};
}

function readStep(
	rng: Rng,
	profile: CliProfile,
	repoDir: string,
	file: string,
): MockStep {
	return {
		thinkMs: rng.int(800, 4000),
		toolCalls: [profile.tools.read(file, repoDir)],
		tag: "tool",
	};
}

const idleMs = (rng: Rng) => rng.int(30_000, 120_000);
const answerDelayMs = (rng: Rng) => rng.int(2_000, 20_000);

export const SHARED_SCENARIOS: readonly ScenarioDef[] = [
	{
		name: "text-turn",
		weight: 3,
		plan: (rng) => {
			const steps = [finalStep(rng)];
			return {
				steps,
				async run(kit) {
					await kit.prompt(rng.pick(PROMPTS));
					await kit.stepSent(0);
					await kit.idle(idleMs(rng));
				},
			};
		},
	},
	{
		name: "approve",
		weight: 5,
		plan: (rng, profile, repoDir) => {
			const steps = [gatedShell(rng, profile, repoDir), finalStep(rng)];
			return {
				steps,
				async run(kit) {
					await kit.prompt(rng.pick(PROMPTS));
					await kit.stepSent(0);
					await kit.ctl.sleep(answerDelayMs(rng));
					await kit.expectDialog();
					await kit.approve();
					await kit.stepSent(1);
					await kit.idle(idleMs(rng));
				},
			};
		},
	},
	{
		name: "deny",
		weight: 3,
		plan: (rng, profile, repoDir) => {
			const steps = [
				gatedShell(rng, profile, repoDir),
				finalStep(rng, "Understood, I will not run it."),
			];
			return {
				steps,
				async run(kit) {
					await kit.prompt(rng.pick(PROMPTS));
					await kit.stepSent(0);
					await kit.ctl.sleep(answerDelayMs(rng));
					await kit.expectDialog();
					await kit.deny();
					if (!profile.denyEndsTurn || !profile.shellIsGated)
						await kit.stepSent(1);
					await kit.idle(rng.int(30_000, 70_000));
				},
			};
		},
	},
	{
		name: "multi-tool",
		weight: 4,
		plan: (rng, profile, repoDir) => {
			const steps = [
				readStep(rng, profile, repoDir, "a.js"),
				readStep(rng, profile, repoDir, "src/util.js"),
				readStep(rng, profile, repoDir, "README.md"),
				gatedShell(rng, profile, repoDir),
				readStep(rng, profile, repoDir, "notes.txt"),
				finalStep(rng),
			];
			return {
				steps,
				async run(kit) {
					await kit.prompt(rng.pick(PROMPTS));
					await kit.stepSent(3, 90_000);
					await kit.ctl.sleep(answerDelayMs(rng));
					await kit.expectDialog();
					await kit.approve();
					await kit.stepSent(5, 90_000);
					await kit.idle(idleMs(rng));
				},
			};
		},
	},
	{
		name: "long-think",
		weight: 3,
		plan: (rng) => {
			const steps: MockStep[] = [
				{
					thinkMs: rng.int(25_000, 60_000),
					text: rng.pick(ANSWERS),
					streamMs: rng.int(2000, 8000),
					tag: "final",
				},
			];
			return {
				steps,
				async run(kit) {
					await kit.prompt(rng.pick(PROMPTS));
					await kit.stepSent(0, 120_000);
					await kit.idle(rng.int(30_000, 60_000));
				},
			};
		},
	},
	{
		name: "cancel",
		weight: 3,
		plan: (rng) => {
			const steps: MockStep[] = [
				{ thinkMs: 60_000, text: "This should never be shown.", tag: "final" },
				finalStep(rng),
			];
			return {
				steps,
				async run(kit) {
					await kit.prompt(rng.pick(PROMPTS));
					await kit.stepRequested(0);
					await kit.ctl.sleep(rng.int(3000, 9000));
					await kit.cancel();
					await kit.idle(rng.int(30_000, 60_000));
					// A second turn after the cancel proves the CLI recovered.
					await kit.prompt("Never mind. Just say hello.");
					await kit.stepSent(1);
					await kit.idle(rng.int(10_000, 30_000));
				},
			};
		},
	},
	{
		name: "model-error",
		weight: 3,
		plan: (rng) => {
			const error = rng.pick([
				{
					status: 401,
					message:
						"Incorrect API key provided: sk-mock. You can find your API key in your account settings.",
					type: "invalid_request_error",
				},
				{
					status: 400,
					message:
						"This model's maximum context length is 8192 tokens. Please reduce the length of the messages.",
					type: "invalid_request_error",
				},
				{
					status: 403,
					message:
						"Your account is not active, please check your billing details.",
					type: "insufficient_quota",
				},
			]);
			const steps: MockStep[] = [
				{ thinkMs: rng.int(1000, 4000), error, tag: "error" },
			];
			return {
				steps,
				async run(kit) {
					await kit.prompt(rng.pick(PROMPTS));
					await kit.mock?.waitFor(
						(e) => e.name === "error" && e.data.step === 0,
						60_000,
					);
					await kit.idle(rng.int(30_000, 90_000));
				},
			};
		},
	},
	{
		name: "resize",
		weight: 3,
		plan: (rng, profile, repoDir) => {
			const steps = [gatedShell(rng, profile, repoDir), finalStep(rng)];
			return {
				steps,
				async run(kit) {
					await kit.prompt(rng.pick(PROMPTS));
					await kit.ctl.sleep(700);
					await kit.resize(rng.pick([90, 100, 140]), rng.pick([28, 34, 50]));
					await kit.stepSent(0);
					await kit.ctl.sleep(rng.int(2000, 6000));
					await kit.resize(rng.pick([72, 80, 160]), rng.pick([24, 30, 45]));
					await kit.ctl.sleep(rng.int(1500, 6000));
					await kit.expectDialog();
					await kit.approve();
					await kit.stepSent(1);
					await kit.ctl.sleep(rng.int(4000, 10_000));
					await kit.resize(rng.pick([100, 120, 132]), rng.pick([30, 40, 43]));
					await kit.idle(rng.int(30_000, 60_000));
				},
			};
		},
	},
	{
		name: "decoy-text",
		weight: 3,
		plan: (rng, profile, repoDir) => {
			const steps = [
				readStep(rng, profile, repoDir, "notes.txt"),
				finalStep(rng, rng.pick(DECOY_ANSWERS)),
			];
			return {
				steps,
				async run(kit) {
					await kit.prompt("Read notes.txt and quote the checklist back to me");
					await kit.stepSent(1, 90_000);
					await kit.idle(idleMs(rng));
				},
			};
		},
	},
	{
		name: "two-turns",
		weight: 3,
		plan: (rng, profile, repoDir) => {
			const steps = [
				finalStep(rng),
				gatedShell(rng, profile, repoDir),
				finalStep(rng),
			];
			return {
				steps,
				async run(kit) {
					await kit.prompt(rng.pick(PROMPTS));
					await kit.stepSent(0);
					await kit.idle(rng.int(30_000, 60_000));
					await kit.prompt("Now run node a.js");
					await kit.stepSent(1);
					await kit.ctl.sleep(answerDelayMs(rng));
					await kit.expectDialog();
					await kit.approve();
					await kit.stepSent(2);
					await kit.idle(rng.int(30_000, 60_000));
				},
			};
		},
	},
	{
		name: "rate-limit",
		weight: 1,
		plan: (rng) => {
			// CLIs retry 429s on their own schedule; while they do, the driver
			// has no honest way to know the state, so it says `unknown`.
			const steps: MockStep[] = [
				{ thinkMs: 800, rateLimit: { retryAfterSec: 2 }, tag: "rate-limit" },
				finalStep(rng),
			];
			return {
				steps,
				async run(kit) {
					await kit.prompt(rng.pick(PROMPTS));
					await kit.mock?.waitFor(
						(e) => e.name === "error" && e.data.step === 0,
						60_000,
					);
					kit.label("unknown", "model.sent-rate-limit");
					await kit.ctl.sleep(45_000);
					// If the CLI retried, the request/response labels took over.
					await kit.idle(rng.int(20_000, 40_000));
				},
			};
		},
	},
];

export function installedVersions(cli: string): string[] {
	const dir = path.join(INSTALL_ROOT, cli);
	if (!existsSync(dir)) return [];
	return readdirSync(dir, { withFileTypes: true })
		.filter((d) => d.isDirectory())
		.map((d) => d.name)
		.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

export type SessionPlan = {
	profile: CliProfile;
	version: string;
	scenario: ScenarioDef;
	index: number;
};

export async function recordOne(plan: SessionPlan): Promise<string> {
	const { profile, version, scenario, index } = plan;
	const repo = repoName(profile.cli, index);
	const id = `${profile.cli}-${version}-${scenario.name}-${String(index).padStart(3, "0")}`;
	const rng = makeRng(id);
	// Short run directory: agent TUIs print the working directory in their
	// footer and a very long path wraps it.
	const runRoot = path.join(INSTALL_ROOT, "_r", fnv1a(id).toString(36));
	rmSync(runRoot, { recursive: true, force: true });
	const repoDir = path.join(runRoot, repo);
	const homeDir = path.join(runRoot, "home");
	mkdirSync(homeDir, { recursive: true });
	makeRepo(repoDir, rng);
	const planned = scenario.plan(rng, profile, repoDir);

	let mock: MockServer | null = null;
	let launch: Launch | null = null;
	let ctx: LaunchContext | null = null;
	// The CLI's argv depends on the mock server's port, which is only known
	// inside `prepare`; the recorder reads command/args after it, so getters.
	const resolved = (): Launch => {
		if (!launch) throw new Error("prepare did not run");
		if (!launch.unsetEnv?.length) return launch;
		return {
			command: "/usr/bin/env",
			args: [
				...launch.unsetEnv.flatMap((n) => ["-u", n]),
				launch.command,
				...launch.args,
			],
		};
	};
	try {
		return await recordSession({
			repoRoot: REPO_ROOT,
			meta: {
				id,
				cli: profile.cli,
				cliVersion: version,
				tier: profile.tier,
				repo,
				scenario: scenario.name,
				origin: "phingoo",
			},
			get command() {
				return resolved().command;
			},
			get args() {
				return resolved().args;
			},
			cwd: repoDir,
			maxSeconds: 420,
			async prepare({ eventsFile }) {
				const start =
					profile.mock === "anthropic"
						? startAnthropicMock
						: profile.mock === "openai-chat"
							? startOpenAiChatMock
							: null;
				mock = start
					? await start({
							eventsFile,
							scenario: { steps: planned.steps, isAux: profile.isAux },
						})
					: null;
				ctx = {
					version,
					installDir: path.join(INSTALL_ROOT, profile.cli, version),
					repoDir,
					homeDir,
					origin: mock?.origin ?? "http://127.0.0.1:9",
					eventsFile,
					scenario: scenario.name,
				};
				launch = profile.launch(ctx);
				return { HOME: homeDir, ...launch.env };
			},
			async drive(ctl) {
				if (!ctx) throw new Error("prepare did not run");
				const kit = makeKit(ctl, mock, profile, rng);
				try {
					if (profile.startup) await profile.startup(ctl, ctx);
					await planned.run(kit);
					kit.label("unknown", "driver.end");
				} catch (err) {
					kit.label("unknown", "driver.error");
					throw err;
				}
			},
		});
	} finally {
		await (mock as MockServer | null)?.close();
		rmSync(runRoot, { recursive: true, force: true });
	}
}

function makeKit(
	ctl: RecorderControl,
	mock: MockServer | null,
	profile: CliProfile,
	rng: Rng,
): Kit {
	let current = "";
	const label = (state: string, basis: string) => {
		if (state === current && state !== "unknown") return;
		current = state;
		ctl.event("label", { state, basis });
	};
	mock?.onEvent((e) => {
		if (e.data.aux) return;
		if (e.name === "request") {
			label("working", "model.request-received");
		} else if (e.name === "response-end" && !e.data.aborted) {
			// "gated": the CLI answers this response with a dialog (a tool
			// call that needs approval, or for text-protocol CLIs a reply that
			// proposes a command / mentions a file).
			if (e.data.tag === "gated") {
				label("waiting", "model.sent-gated-tool-call");
			} else if (e.data.kind === "text") {
				label("done", "model.sent-final-response");
			}
		} else if (e.name === "error" && e.data.kind === "error") {
			label("failed", "model.sent-error");
		}
	});
	const stepEvent = (
		name: MockModelEvent["name"],
		index: number,
		timeoutMs: number,
	) => {
		if (!mock) throw new Error("no model server in this tier");
		return mock.waitFor(
			(e) => e.name === name && e.data.step === index && !e.data.aborted,
			timeoutMs,
		);
	};
	const press = async (keys: string | readonly string[]) => {
		const list = typeof keys === "string" ? [keys] : keys;
		for (let i = 0; i < list.length; i++) {
			if (i > 0) await ctl.sleep(200);
			ctl.send(list[i]);
		}
	};
	return {
		ctl,
		mock,
		profile,
		rng,
		label,
		async prompt(text) {
			await ctl.waitFor(
				profile.screens.ready,
				profile.startupTimeoutMs ?? 60_000,
			);
			await ctl.sleep(300);
			ctl.send(text);
			await ctl.sleep(400);
			ctl.send(profile.keys.submit);
			label("working", "driver.submit-prompt");
		},
		stepSent: (index, timeoutMs = 60_000) =>
			stepEvent("response-end", index, timeoutMs),
		stepRequested: (index, timeoutMs = 60_000) =>
			stepEvent("request", index, timeoutMs),
		// A CLI without permission prompts (shellIsGated false) runs the same
		// scenarios with the dialog steps as no-ops.
		async expectDialog() {
			if (!profile.shellIsGated) return;
			await ctl.waitFor(profile.screens.permission, 8000);
		},
		async approve() {
			if (!profile.shellIsGated) return;
			await press(profile.keys.approve);
			label("working", "driver.pressed-approve-on-permission");
			await ctl.sleep(50);
		},
		async deny() {
			if (!profile.shellIsGated) return;
			await press(profile.keys.deny);
			label(
				profile.denyEndsTurn ? "done" : "working",
				"driver.pressed-deny-on-permission",
			);
			await ctl.sleep(50);
		},
		async cancel() {
			await press(profile.keys.cancel);
			label("done", "driver.pressed-cancel");
			await ctl.sleep(50);
		},
		async idle(ms) {
			await ctl.sleep(Math.max(Math.min(ms, 30_000), ms * IDLE_SCALE));
		},
		async resize(cols, rows) {
			ctl.resize(cols, rows);
			await ctl.sleep(200);
		},
	};
}

function weighted(
	scenarios: readonly ScenarioDef[],
	count: number,
	rng: Rng,
): ScenarioDef[] {
	// Every scenario at least once, then by weight.
	const out: ScenarioDef[] = [...scenarios].slice(0, count);
	const total = scenarios.reduce((s, d) => s + d.weight, 0);
	while (out.length < count) {
		let r = rng() * total;
		for (const d of scenarios) {
			r -= d.weight;
			if (r <= 0) {
				out.push(d);
				break;
			}
		}
	}
	return out;
}

export type BatchOptions = {
	versions?: string[];
	perVersion: number;
	concurrency: number;
	only?: string[];
	/** First session index (so batches can be appended). */
	offset?: number;
};

export async function recordBatch(
	profile: CliProfile,
	options: BatchOptions,
): Promise<{ recorded: number; errors: string[] }> {
	const versions = options.versions ?? installedVersions(profile.cli);
	if (versions.length === 0)
		throw new Error(`${profile.cli}: nothing installed`);
	let scenarios = [
		...(profile.scenarios ?? SHARED_SCENARIOS),
		...(profile.extraScenarios ?? []),
	].filter((s) => !profile.skip?.includes(s.name));
	if (options.only)
		scenarios = scenarios.filter((s) => options.only?.includes(s.name));
	const plans: SessionPlan[] = [];
	let index = options.offset ?? 0;
	for (const version of versions) {
		const rng = makeRng(
			`${profile.cli}:${version}:batch:${options.offset ?? 0}`,
		);
		for (const scenario of weighted(scenarios, options.perVersion, rng)) {
			plans.push({ profile, version, scenario, index: index++ });
		}
	}
	// Longest-first would starve the short ones of variety; just interleave.
	const errors: string[] = [];
	let recorded = 0;
	let next = 0;
	const worker = async () => {
		while (next < plans.length) {
			const plan = plans[next++];
			try {
				const dir = await recordOne(plan);
				if (existsSync(path.join(dir, "DRIVER_ERROR.txt"))) {
					// The driver lost track of the CLI, so the labels written so
					// far cannot be trusted: a failed recording is set aside (not
					// scored, not deleted) and counted in the batch report.
					const aside = path.join(INSTALL_ROOT, "_failed", path.basename(dir));
					rmSync(aside, { recursive: true, force: true });
					mkdirSync(path.dirname(aside), { recursive: true });
					cpSync(dir, aside, { recursive: true });
					rmSync(dir, { recursive: true, force: true });
					errors.push(
						`${plan.version} ${plan.scenario.name} #${plan.index}: driver error (set aside)`,
					);
					continue;
				}
				recorded++;
				process.stdout.write(
					`${profile.cli} ${plan.version} ${plan.scenario.name} #${plan.index} ok\n`,
				);
			} catch (err) {
				errors.push(
					`${plan.version} ${plan.scenario.name} #${plan.index}: ${String(err)}`,
				);
			}
		}
	};
	await Promise.all(Array.from({ length: options.concurrency }, worker));
	return { recorded, errors };
}

/** `tsx drivers/<cli>.ts [--versions a,b] [--n 16] [--concurrency 6] [--only x,y] [--offset 0]` */
export async function runProfileCli(profile: CliProfile): Promise<void> {
	const argv = process.argv.slice(2);
	const get = (name: string) => {
		const i = argv.indexOf(`--${name}`);
		return i < 0 ? undefined : argv[i + 1];
	};
	const result = await recordBatch(profile, {
		versions: get("versions")?.split(","),
		perVersion: Number(get("n") ?? 16),
		concurrency: Number(get("concurrency") ?? 6),
		only: get("only")?.split(","),
		offset: get("offset") ? Number(get("offset")) : 0,
	});
	process.stdout.write(
		`${profile.cli}: recorded ${result.recorded}, ${result.errors.length} with errors\n${result.errors.join("\n")}\n`,
	);
	process.exit(0);
}

export function isMain(metaUrl: string): boolean {
	return (
		process.argv[1] !== undefined &&
		path.resolve(process.argv[1]) === fileURLToPath(metaUrl)
	);
}
