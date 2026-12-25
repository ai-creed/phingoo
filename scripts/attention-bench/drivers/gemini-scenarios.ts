// Scenario scripts shared by the Gemini CLI and Qwen Code recording drivers.
// A scenario = the scripted model's steps + what the "user" types. Timings
// are drawn from the session's seeded RNG so no two recordings are alike.
import type { MockStep } from "../mock-llm/scenario.js";
import type { Rng, Scenario, ScenarioEnv, Session } from "./gemini-shared.js";

const SENTENCES = [
	"I looked through the project layout and the entry points.",
	"The configuration module exports three constants that the service reads at start-up.",
	"Nothing else in the repository depends on the old value, so the change is safe.",
	"The check script prints a single summary line and exits with status zero.",
	"I kept the public interface unchanged and only touched the internals.",
	"There is no lockfile yet, which is fine for a package without dependencies.",
	"The README could use a short section on how to run the checks locally.",
	"Retries are bounded, so a flaky upstream cannot stall the worker forever.",
	"I would add a regression test before changing the timeout again.",
	"The git history is a single commit, so there is nothing to rebase.",
	"Next I would wire the region setting through an environment variable.",
	"Let me know if you want this split into smaller commits.",
];

const PROMPTS = [
	"summarize what this repo does",
	"explain src/config.ts to me",
	"what would you improve here?",
	"is the timeout value reasonable?",
	"how do I run the checks",
	"review the package.json scripts",
	"describe the project structure",
	"any obvious bugs in this code?",
];

const THOUGHTS = [
	"**Reading the project** I am scanning the repository structure to see which files matter for this request.",
	"**Weighing the options** There are two ways to do this; the smaller change is easier to review.",
	"**Checking assumptions** The configuration values are plain constants, so no migration is needed.",
	"**Planning the edit** I will change one line and leave the formatting alone.",
];

function prose(rng: Rng, min: number, max: number): string {
	const n = rng.int(min, max);
	const out: string[] = [];
	for (let i = 0; i < n; i++) out.push(rng.pick(SENTENCES));
	return out.join(" ");
}

function paragraphs(rng: Rng, count: number): string {
	return Array.from({ length: count }, () => prose(rng, 2, 5)).join("\n\n");
}

function final(rng: Rng, extra: Partial<MockStep> = {}): MockStep {
	return {
		thinkMs: rng.int(800, 4000),
		text: prose(rng, 1, 4),
		streamMs: rng.int(300, 2500),
		tag: "final",
		...extra,
	};
}

const prompt = (s: Session) => s.rng.pick(PROMPTS);

const SHELL_COMMANDS = [
	["touch build.stamp", "Create a build stamp"],
	["mkdir -p dist && cp README.md dist/", "Prepare the dist folder"],
	["rm -f old.log tmp.out", "Remove stale logs"],
	["git add -A && git commit -qm wip --allow-empty", "Commit work in progress"],
	["npm test", "Run the test script"],
	["node src/check.js > check.out", "Save the check output"],
] as const;

// Qwen Code refuses `sleep N && ...`; a quiet node timer is accepted by both.
function slowCommand(seconds: number, out: string): string {
	return `node -e "setTimeout(() => console.log('built'), ${seconds * 1000})" > ${out}`;
}

function shellStep(env: ScenarioEnv, extra: Partial<MockStep> = {}): MockStep {
	const [command, description] = env.rng.pick(SHELL_COMMANDS);
	return {
		thinkMs: env.rng.int(700, 3500),
		text: env.rng.chance(0.7) ? prose(env.rng, 1, 2) : undefined,
		streamMs: 400,
		toolCalls: [{ name: env.t.shell, args: env.a.shell(command, description) }],
		tag: "gated",
		...extra,
	};
}

function writeStep(env: ScenarioEnv, file: string, lines: number): MockStep {
	const content = `${Array.from(
		{ length: lines },
		(_, i) => `- note ${i + 1}: ${env.rng.pick(SENTENCES)}`,
	).join("\n")}\n`;
	return {
		thinkMs: env.rng.int(700, 3000),
		text: env.rng.chance(0.6) ? prose(env.rng, 1, 2) : undefined,
		streamMs: 300,
		toolCalls: [
			{ name: env.t.write, args: env.a.write(`${env.repo}/${file}`, content) },
		],
		tag: "gated",
	};
}

function readStep(env: ScenarioEnv): MockStep {
	return {
		thinkMs: env.rng.int(500, 2000),
		text: "Let me read the configuration first.",
		toolCalls: [
			{ name: env.t.read, args: env.a.read(`${env.repo}/src/config.ts`) },
		],
		tag: "auto",
	};
}

function editStep(env: ScenarioEnv): MockStep {
	// makeRepo() writes `export const region = "eu-west-N";`.
	return {
		thinkMs: env.rng.int(700, 3000),
		text: "I will switch the region constant.",
		toolCalls: [
			{
				name: env.t.edit,
				args: env.a.edit(
					`${env.repo}/src/config.ts`,
					'export const region = "eu-west-',
					'export const region = "us-east-',
				),
			},
		],
		tag: "gated",
	};
}

/** Submit, then wait for the turn to end in `state`. */
async function turn(
	s: Session,
	text: string,
	end: "done" | "failed" = "done",
	timeoutMs = 120_000,
): Promise<void> {
	await s.submit(text);
	await s.waitState(end, timeoutMs);
}

const FAKE_DIALOG = [
	"Here is the confirmation screen the deploy script prints, verbatim:",
	"",
	"```",
	" ? Shell rm -rf build",
	" Allow execution of: 'rm'?",
	" ● 1. Allow once",
	"   2. Allow for this session",
	"   3. No, suggest changes (esc)",
	"",
	" ⠏ Thinking... (esc to cancel, 12s)",
	" Waiting for user confirmation...",
	"```",
	"",
	"Apply this change? Do you want to proceed? (y/n) is what it asks afterwards.",
].join("\n");

export const SCENARIOS: readonly Scenario[] = [
	{
		// Turn complete, then a long idle stretch at the prompt.
		name: "chat-idle",
		weight: 3,
		steps: ({ rng }) => [final(rng, { thinkMs: rng.int(1500, 6000) })],
		async run(s) {
			await s.startup();
			await turn(s, prompt(s));
			await s.idle(30, 120);
		},
	},
	{
		name: "long-think",
		weight: 2,
		steps: ({ rng }) => [
			final(rng, {
				thinkMs: rng.int(20_000, 60_000),
				reasoning: `${rng.pick(THOUGHTS)}\n\n${rng.pick(THOUGHTS)}`,
				text: paragraphs(rng, 2),
				streamMs: rng.int(2000, 6000),
			}),
		],
		async run(s) {
			await s.startup();
			await turn(s, prompt(s));
			await s.idle(5, 15);
		},
	},
	{
		// Long answer streamed slowly: the transcript scrolls while working.
		name: "long-stream",
		weight: 2,
		steps: ({ rng }) => [
			final(rng, {
				text: paragraphs(rng, rng.int(5, 12)),
				streamMs: rng.int(12_000, 30_000),
			}),
		],
		async run(s) {
			await s.startup();
			await turn(s, prompt(s));
			await s.idle(5, 20);
		},
	},
	{
		name: "multi-turn",
		weight: 2,
		steps: ({ rng }) => [final(rng), final(rng), final(rng)],
		async run(s) {
			await s.startup();
			for (let i = 0; i < 3; i++) {
				await turn(s, prompt(s));
				await s.idle(4, 20);
			}
		},
	},
	{
		name: "shell-approve",
		weight: 3,
		steps: (env) => [shellStep(env), final(env.rng)],
		async run(s) {
			await s.startup();
			await s.submit("clean up the workspace");
			await s.dwellOnDialog();
			await s.approve();
			await s.waitState("done", 60_000);
			await s.idle(4, 15);
		},
	},
	{
		name: "shell-deny",
		weight: 2,
		steps: (env) => [shellStep(env), final(env.rng)],
		async run(s) {
			await s.startup();
			await s.submit("commit what we have");
			await s.dwellOnDialog();
			s.decline();
			await s.idle(8, 25);
			if (s.state() !== "done") {
				throw new Error("the CLI kept going after the tool was declined");
			}
		},
	},
	{
		// The command keeps running for a while after it was approved.
		name: "shell-slow",
		weight: 2,
		steps: (env) => {
			const secs = env.rng.int(8, 25);
			return [
				shellStep(env, {
					toolCalls: [
						{
							name: env.t.shell,
							args: env.a.shell(
								slowCommand(secs, "build.log"),
								"Run the slow build",
							),
						},
					],
				}),
				final(env.rng),
			];
		},
		async run(s) {
			await s.startup();
			await s.submit("run the build");
			await s.dwellOnDialog(2000, 10_000);
			await s.approve();
			await s.waitState("done", 90_000);
			await s.idle(4, 12);
		},
	},
	{
		name: "write-approve",
		weight: 3,
		steps: (env) => [
			writeStep(env, "NOTES.md", env.rng.int(2, 14)),
			final(env.rng),
		],
		async run(s) {
			await s.startup();
			await s.submit("write your notes to NOTES.md");
			await s.dwellOnDialog();
			await s.approve();
			await s.waitState("done", 60_000);
			await s.idle(4, 15);
		},
	},
	{
		name: "write-deny",
		weight: 1,
		steps: (env) => [
			writeStep(env, "TODO.md", env.rng.int(2, 30)),
			final(env.rng),
		],
		async run(s) {
			await s.startup();
			await s.submit("draft a TODO file");
			await s.dwellOnDialog();
			s.decline();
			await s.idle(8, 20);
			if (s.state() !== "done") {
				throw new Error("the CLI kept going after the tool was declined");
			}
		},
	},
	{
		// Edit with a diff in the confirmation dialog.
		name: "edit-approve",
		weight: 3,
		steps: (env) => [readStep(env), editStep(env), final(env.rng)],
		async run(s) {
			await s.startup();
			await s.submit("move us to the us-east region");
			await s.dwellOnDialog();
			await s.approve();
			await s.waitState("done", 60_000);
			await s.idle(4, 15);
		},
	},
	{
		// "Allow for this session": the second write may run with no dialog.
		// Only the CLI's own permission hook says which, so hooks are required.
		name: "always-allow",
		weight: 2,
		hooks: "required",
		steps: (env) => [
			writeStep(env, "docs/one.md", 4),
			{ ...writeStep(env, "docs/two.md", 6), tag: "maybe-gated" },
			final(env.rng),
		],
		async run(s) {
			await s.startup();
			await s.submit("write two short docs");
			await s.dwellOnDialog();
			await s.approve(2);
			// Either a second dialog (hook says so) or straight to the end.
			for (let i = 0; i < 3 && s.state() !== "done"; i++) {
				await Promise.race([
					s.waitState("waiting", 60_000),
					s.waitState("done", 60_000),
				]);
				if (s.state() === "waiting") {
					await s.dwellOnDialog(2000, 8000);
					await s.approve();
				}
			}
			await s.waitState("done", 60_000);
			await s.idle(4, 12);
		},
	},
	{
		name: "multi-tool",
		weight: 3,
		steps: (env) => [
			readStep(env),
			{
				thinkMs: env.rng.int(500, 2500),
				toolCalls: [{ name: env.t.list, args: env.a.list(env.repo) }],
				tag: "auto",
			},
			shellStep(env),
			writeStep(env, "CHANGELOG.md", 5),
			final(env.rng, { text: paragraphs(env.rng, 2) }),
		],
		async run(s) {
			await s.startup();
			await s.submit("inspect the repo, tidy up and write a changelog");
			await s.dwellOnDialog(2000, 12_000);
			await s.approve();
			await s.dwellOnDialog(2000, 12_000);
			await s.approve();
			await s.waitState("done", 60_000);
			await s.idle(4, 12);
		},
	},
	{
		// No dialogs at all: tools run on their own, one of them for a while.
		name: "yolo",
		weight: 2,
		args: ["--yolo"],
		steps: (env) => [
			readStep(env),
			{
				...shellStep(env, {
					toolCalls: [
						{
							name: env.t.shell,
							args: env.a.shell(
								slowCommand(env.rng.int(4, 12), "run.log"),
								"Run the checks",
							),
						},
					],
				}),
				tag: "auto",
			},
			{ ...writeStep(env, "REPORT.md", 6), tag: "auto" },
			final(env.rng),
		],
		async run(s) {
			await s.startup();
			await turn(s, "run the checks and write a report");
			await s.idle(4, 12);
		},
	},
	{
		name: "esc-cancel",
		weight: 2,
		steps: ({ rng }) => [
			{ thinkMs: 120_000, text: "never sent", tag: "cancelled" },
			final(rng),
		],
		async run(s) {
			await s.startup();
			await s.submit(prompt(s));
			await s.mock.waitFor((e) => e.name === "request" && !e.data.aux, 30_000);
			await s.sleep(s.rng.int(3000, 12_000));
			s.cancel();
			await s.idle(5, 15);
			if (s.state() !== "done") throw new Error("Esc did not end the turn");
			await turn(s, prompt(s));
			await s.idle(3, 10);
		},
	},
	{
		// A request the API rejects outright (not retried): the turn fails.
		name: "model-error",
		weight: 2,
		steps: ({ rng }) => [
			{
				thinkMs: rng.int(800, 4000),
				error: {
					status: 400,
					message: "Request contains an invalid argument.",
					type: "INVALID_ARGUMENT",
				},
				tag: "fatal",
			},
			final(rng),
		],
		async run(s) {
			await s.startup();
			await turn(s, prompt(s), "failed");
			await s.idle(8, 30);
			if (s.state() !== "failed") {
				throw new Error("the CLI kept going after a fatal API error");
			}
			await turn(s, prompt(s));
			await s.idle(3, 10);
		},
	},
	{
		// Server errors the CLI retries by itself: working the whole time.
		name: "retry-then-ok",
		weight: 1,
		steps: ({ rng, cli }) => [
			cli === "gemini"
				? {
						thinkMs: rng.int(500, 2000),
						error: {
							status: 500,
							message: "Internal error encountered.",
							type: "INTERNAL",
						},
						tag: "retried",
					}
				: {
						thinkMs: rng.int(500, 2000),
						rateLimit: { retryAfterSec: 1, message: "Rate limit reached" },
						tag: "retried",
					},
			final(rng),
		],
		async run(s) {
			await s.startup();
			await turn(s, prompt(s));
			await s.idle(3, 10);
		},
	},
	{
		// Daily quota exhausted. Gemini CLI opens a "Keep trying / Stop"
		// dialog and waits there.
		name: "quota-dialog",
		weight: 2,
		clis: ["gemini"],
		steps: ({ rng }) => [
			{
				thinkMs: rng.int(800, 3000),
				rateLimit: { retryAfterSec: 0 },
				tag: "quota-dialog",
			},
			final(rng),
		],
		async run(s) {
			await s.startup();
			await s.submit(prompt(s));
			await s.waitState("waiting", 90_000);
			const before = s.mainRequests();
			await s.sleep(s.rng.int(3000, 20_000));
			if (s.mainRequests() !== before) {
				throw new Error("no quota dialog: the CLI retried by itself");
			}
			if (s.rng.chance(0.5)) {
				// "Keep trying": a new request goes out.
				await s.choose(1, "working", "driver.quota-keep-trying");
				await s.waitState("done", 60_000);
			} else {
				// "Stop": the turn ends on the quota error.
				s.failTurn();
				await s.choose(2, "failed", "driver.quota-stop");
			}
			await s.idle(5, 15);
		},
	},
	{
		// Qwen Code retries 429s by itself with a growing back-off (it was
		// still retrying after 400 s of nothing but 429s): working throughout.
		name: "quota-retries",
		weight: 2,
		clis: ["qwen"],
		maxSeconds: 600,
		steps: ({ rng }) => [
			...Array.from({ length: rng.int(3, 5) }, () => ({
				rateLimit: {
					retryAfterSec: 1,
					message: "You exceeded your current quota, please check your plan.",
				},
				tag: "retried",
			})),
			final(rng),
		],
		async run(s) {
			await s.startup();
			await turn(s, prompt(s), "done", 400_000);
			await s.idle(5, 15);
		},
	},
	{
		name: "resize",
		weight: 2,
		steps: ({ rng }) => [
			final(rng, {
				thinkMs: rng.int(8000, 15_000),
				reasoning: rng.pick(THOUGHTS),
				text: paragraphs(rng, 6),
				streamMs: rng.int(8000, 14_000),
			}),
		],
		async run(s) {
			await s.startup();
			await s.submit(prompt(s));
			await s.sleep(s.rng.int(2000, 5000));
			s.ctl.resize(s.rng.pick([90, 100, 132]), s.rng.pick([28, 36, 50]));
			await s.sleep(s.rng.int(4000, 9000));
			s.ctl.resize(s.rng.pick([150, 110, 84]), s.rng.pick([30, 44]));
			await s.waitState("done", 90_000);
			await s.idle(3, 8);
			s.ctl.resize(120, 40);
			await s.idle(4, 10);
		},
	},
	{
		// Slash-command menu and typing at the prompt: nothing is running.
		name: "slash-menu",
		weight: 2,
		steps: ({ rng }) => [final(rng)],
		async run(s) {
			await s.startup();
			await turn(s, prompt(s));
			await s.idle(2, 6);
			await s.type("/");
			await s.idle(2, 6);
			await s.type(s.rng.pick(["he", "st", "mo", "ab"]));
			await s.idle(2, 5);
			s.ctl.send("\x7f\x7f\x7f");
			await s.idle(2, 5);
			await s.type("how would I ");
			await s.idle(3, 8);
			// Ctrl+U clears the line; still idle at the prompt.
			s.ctl.send("\x15");
			await s.idle(2, 5);
			// A dialog the USER opened is not the agent asking: stop scoring.
			s.label("unknown", "driver.opened-own-dialog");
			await s.type(s.rng.pick(["/theme", "/help", "/model"]));
			s.ctl.send("\r");
			await s.idle(3, 8);
		},
	},
	{
		// The transcript quotes a permission dialog and a spinner line.
		name: "fake-dialog-text",
		weight: 2,
		steps: ({ rng }) => [
			final(rng, { text: FAKE_DIALOG, streamMs: rng.int(500, 3000) }),
		],
		async run(s) {
			await s.startup();
			await turn(s, "show me the prompt the deploy script prints");
			await s.idle(15, 45);
		},
	},
	{
		// Folder-trust dialog before anything else (no hook can fire yet, so
		// the label's timing comes from the screen and says so).
		name: "folder-trust",
		weight: 2,
		clis: ["gemini"],
		folderTrust: true,
		steps: ({ rng }) => [final(rng)],
		async run(s) {
			s.hookLabels = false;
			await s.ctl.waitFor(/Do you trust/i, 150_000);
			s.label("waiting", "screen.trust-dialog");
			await s.sleep(s.rng.int(3000, 18_000));
			// The CLI restarts itself after the answer.
			s.ctl.send("\r");
			s.label("unknown", "driver.answered-trust");
			await s.sleep(1500);
			await s.ctl.waitFor(s.p.readyPattern, 150_000);
			await s.sleep(2500);
			s.hookLabels = true;
			await turn(s, prompt(s));
			await s.idle(4, 12);
		},
	},
	{
		// First run with no credentials: the sign-in / provider picker.
		name: "first-run-auth",
		weight: 3,
		tier: "no-login",
		hooks: "none",
		auth: false,
		steps: () => [],
		async run(s) {
			await s.ctl.waitFor(
				/How would you like to authenticate|Connect a Provider|Select Auth|Get started/i,
				150_000,
			);
			s.label("waiting", "screen.auth-dialog");
			await s.sleep(s.rng.int(4000, 15_000));
			s.ctl.send("\x1b[B");
			await s.sleep(s.rng.int(1000, 4000));
			s.ctl.send("\x1b[A");
			await s.sleep(s.rng.int(4000, 25_000));
		},
	},
];
