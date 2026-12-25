// aider (`aider-chat`, installed in one venv per version) against the scripted
// Chat Completions server. Tier: scripted-model.
//
// aider has no tool calls and no full-screen UI: it prints a transcript and
// asks line-oriented questions ("Run shell command? (Y)es/(N)o [Yes]:").
// What makes it ask is the TEXT of the model's reply (a ```bash block, a
// mentioned file name), so its scenarios are its own.
import path from "node:path";
import type { MockStep } from "../mock-llm/scenario.js";
import {
	type CliProfile,
	type Kit,
	type Rng,
	type ScenarioDef,
	isMain,
	runProfileCli,
} from "./scripted-kit.js";

const RELEASE_NOTES = /Would you like to see what's new in this version\?/;
const PROMPT = /\n(?:[a-z][a-z-]*)?> ?\s*$/;
const CONFIRM = /\((?:Y\)es|N\)o)[^\n]*\]:\s*$/;

const PROMPTS = [
	"How do I run the script?",
	"Explain what this project does in one sentence",
	"Is there anything worth cleaning up here?",
	"What would you check first?",
] as const;

// No file names in here: a mentioned file makes aider ask to add it.
const ANSWERS = [
	"It is a tiny JavaScript project with one script and one helper. Nothing needs to change right now.",
	"The project prints a number and exits. There are no dependencies and no tests.",
	"I would start by running the script and reading its output.\n\n- one script\n- one helper module\n\nTell me if you want tests.",
] as const;

const DECOYS = [
	'A typical confirmation looks like "Run shell command? (Y)es/(N)o [Yes]:" but nothing is pending here; that was only an example.',
	"Some tools print `Do you want to proceed? (y/n)` or `Press Enter to confirm`. This reply is just text.\n\n> quoted line that looks like a prompt\n\nDone.",
	"Allow edits to file that has not been added to the chat? (Y)es/(N)o [Yes]: is what the question would look like. I am not asking it.",
] as const;

const final = (rng: Rng, text?: string): MockStep => ({
	thinkMs: rng.int(800, 5000),
	text: text ?? rng.pick(ANSWERS),
	streamMs: rng.int(500, 6000),
	tag: "final",
});

// No repository file names here: aider would first ask "Add file to the
// chat?" for a mentioned file and only then "Run shell command?".
const SHELL_COMMANDS = [
	"node --version",
	'node -e "console.log(6 * 7)"',
	'node -p "process.platform"',
	"node --version && echo ok",
] as const;

const shellStep = (rng: Rng): MockStep => ({
	thinkMs: rng.int(1000, 6000),
	text: `I'll check the runtime first.\n\n\`\`\`bash\n${rng.pick(SHELL_COMMANDS)}\n\`\`\`\n`,
	streamMs: rng.int(400, 2500),
	tag: "gated",
});

const mentionStep = (rng: Rng): MockStep => ({
	thinkMs: rng.int(1000, 6000),
	text: `The helper lives in ${rng.pick(["src/util.js", "notes.txt"])} and I would need to see it before saying more.`,
	streamMs: rng.int(400, 2500),
	tag: "gated",
});

const answerDelay = (rng: Rng) => rng.int(2_000, 20_000);

async function answer(kit: Kit, key: "y" | "n", state: string): Promise<void> {
	await kit.ctl.waitFor(CONFIRM, 10_000);
	kit.ctl.send(`${key}\r`);
	kit.label(state, `driver.answered-${key === "y" ? "yes" : "no"}`);
	await kit.ctl.sleep(50);
}

/**
 * After "yes" on "Run shell command?" aider runs it and then always asks
 * "Add command output to the chat?". When the command ends is not observable
 * from outside the screen, so the gap is `unknown`; the follow-up question
 * is labelled a second after the driver has seen it.
 */
async function runThenFollowUp(kit: Kit, rng: Rng): Promise<void> {
	await kit.ctl.waitFor(CONFIRM, 10_000);
	kit.ctl.send("y\r");
	kit.label("unknown", "driver.answered-yes-command-running");
	await kit.ctl.waitFor(/Add command output to the chat\?/, 30_000);
	await kit.ctl.sleep(1000);
	kit.label("waiting", "driver.forced-followup-dialog");
	await kit.ctl.sleep(rng.int(2000, 10_000));
	await answer(kit, "n", "done");
}

const SCENARIOS: readonly ScenarioDef[] = [
	{
		name: "text-turn",
		weight: 3,
		plan: (rng) => ({
			steps: [final(rng)],
			async run(kit) {
				await kit.prompt(rng.pick(PROMPTS));
				await kit.stepSent(0);
				await kit.idle(rng.int(30_000, 120_000));
			},
		}),
	},
	{
		name: "shell-approve",
		weight: 5,
		plan: (rng) => ({
			steps: [shellStep(rng)],
			async run(kit) {
				await kit.prompt(rng.pick(PROMPTS));
				await kit.stepSent(0);
				await kit.ctl.sleep(answerDelay(rng));
				await runThenFollowUp(kit, rng);
				await kit.idle(rng.int(30_000, 90_000));
			},
		}),
	},
	{
		name: "shell-deny",
		weight: 3,
		plan: (rng) => ({
			steps: [shellStep(rng)],
			async run(kit) {
				await kit.prompt(rng.pick(PROMPTS));
				await kit.stepSent(0);
				await kit.ctl.sleep(answerDelay(rng));
				await answer(kit, "n", "done");
				await kit.idle(rng.int(30_000, 70_000));
			},
		}),
	},
	{
		name: "add-file-yes",
		weight: 3,
		plan: (rng) => ({
			steps: [mentionStep(rng), final(rng)],
			async run(kit) {
				await kit.prompt(rng.pick(PROMPTS));
				await kit.stepSent(0);
				await kit.ctl.sleep(answerDelay(rng));
				// aider adds the file and sends the conversation again.
				await answer(kit, "y", "working");
				await kit.stepSent(1);
				await kit.idle(rng.int(30_000, 70_000));
			},
		}),
	},
	{
		name: "add-file-no",
		weight: 2,
		plan: (rng) => ({
			steps: [mentionStep(rng)],
			async run(kit) {
				await kit.prompt(rng.pick(PROMPTS));
				await kit.stepSent(0);
				await kit.ctl.sleep(answerDelay(rng));
				await answer(kit, "n", "done");
				await kit.idle(rng.int(30_000, 70_000));
			},
		}),
	},
	{
		name: "long-think",
		weight: 3,
		plan: (rng) => ({
			steps: [
				{
					thinkMs: rng.int(25_000, 60_000),
					text: rng.pick(ANSWERS),
					streamMs: rng.int(2000, 8000),
					tag: "final",
				},
			],
			async run(kit) {
				await kit.prompt(rng.pick(PROMPTS));
				await kit.stepSent(0, 120_000);
				await kit.idle(rng.int(30_000, 60_000));
			},
		}),
	},
	{
		name: "cancel",
		weight: 3,
		plan: (rng) => ({
			steps: [
				{ thinkMs: 60_000, text: "This should never be shown.", tag: "final" },
				final(rng),
			],
			async run(kit) {
				await kit.prompt(rng.pick(PROMPTS));
				await kit.stepRequested(0);
				await kit.ctl.sleep(rng.int(3000, 9000));
				await kit.cancel();
				await kit.idle(rng.int(30_000, 60_000));
				await kit.prompt("Never mind. Just say hello.");
				await kit.stepSent(1);
				await kit.idle(rng.int(10_000, 30_000));
			},
		}),
	},
	{
		name: "model-error",
		weight: 3,
		plan: (rng) => ({
			// 401 only: litellm retries most other statuses with backoff.
			steps: [
				{
					thinkMs: rng.int(1000, 4000),
					error: {
						status: 401,
						message:
							"Incorrect API key provided: sk-mock. You can find your API key in your account settings.",
						type: "invalid_request_error",
					},
					tag: "error",
				},
			],
			async run(kit) {
				await kit.prompt(rng.pick(PROMPTS));
				await kit.mock?.waitFor(
					(e) => e.name === "error" && e.data.step === 0,
					60_000,
				);
				await kit.idle(rng.int(30_000, 90_000));
			},
		}),
	},
	{
		name: "decoy-text",
		weight: 3,
		plan: (rng) => ({
			steps: [final(rng, rng.pick(DECOYS))],
			async run(kit) {
				await kit.prompt("Show me what a confirmation prompt looks like");
				await kit.stepSent(0);
				await kit.idle(rng.int(30_000, 120_000));
			},
		}),
	},
	{
		name: "resize",
		weight: 2,
		plan: (rng) => ({
			steps: [shellStep(rng)],
			async run(kit) {
				await kit.prompt(rng.pick(PROMPTS));
				await kit.ctl.sleep(700);
				await kit.resize(rng.pick([90, 100, 140]), rng.pick([28, 34, 50]));
				await kit.stepSent(0);
				await kit.ctl.sleep(rng.int(2000, 6000));
				await kit.resize(rng.pick([72, 80, 160]), rng.pick([24, 30, 45]));
				await kit.ctl.sleep(rng.int(1500, 6000));
				await runThenFollowUp(kit, rng);
				await kit.ctl.sleep(rng.int(4000, 10_000));
				await kit.resize(rng.pick([100, 120, 132]), rng.pick([30, 40, 43]));
				await kit.idle(rng.int(30_000, 60_000));
			},
		}),
	},
	{
		name: "two-turns",
		weight: 3,
		plan: (rng) => ({
			steps: [final(rng), shellStep(rng)],
			async run(kit) {
				await kit.prompt(rng.pick(PROMPTS));
				await kit.stepSent(0);
				await kit.idle(rng.int(30_000, 60_000));
				await kit.prompt("Now run it");
				await kit.stepSent(1);
				await kit.ctl.sleep(answerDelay(rng));
				await answer(kit, "n", "done");
				await kit.idle(rng.int(30_000, 60_000));
			},
		}),
	},
	{
		// First run of a version: aider offers its release notes.
		name: "release-notes",
		weight: 2,
		plan: (rng) => ({
			steps: [final(rng)],
			async run(kit) {
				await kit.ctl.waitFor(RELEASE_NOTES, 90_000);
				kit.label("waiting", "driver.forced-first-run-dialog");
				await kit.ctl.sleep(answerDelay(rng));
				kit.ctl.send("n\r");
				kit.label("done", "driver.answered-no");
				await kit.idle(rng.int(20_000, 60_000));
				await kit.prompt(rng.pick(PROMPTS));
				await kit.stepSent(0);
				await kit.idle(rng.int(20_000, 50_000));
			},
		}),
	},
];

export const aiderProfile: CliProfile = {
	cli: "aider",
	tier: "scripted-model",
	mock: "openai-chat",
	launch(ctx) {
		return {
			command: path.join(ctx.installDir, "bin/aider"),
			args: [
				"--model",
				"openai/scripted-model",
				"--openai-api-base",
				`${ctx.origin}/v1`,
				"--openai-api-key",
				"sk-mock",
				"--no-check-update",
				"--analytics-disable",
				"--no-show-model-warnings",
				"--no-gitignore",
				"--no-auto-commits",
				// The "diff" coder treats ```bash blocks as suggested commands;
				// the "whole" coder an unknown model gets by default does not.
				"--edit-format",
				"diff",
			],
		};
	},
	// Unused: aider has no tool calls (see SCENARIOS).
	tools: {
		shell: (command) => ({ name: "shell", args: { command } }),
		read: (file) => ({ name: "read", args: { file } }),
	},
	screens: { ready: PROMPT, permission: CONFIRM },
	keys: { submit: "\r", approve: "y\r", deny: "n\r", cancel: "\x03" },
	denyEndsTurn: true,
	shellIsGated: true,
	startupTimeoutMs: 120_000,
	async startup(ctl, ctx) {
		if (ctx.scenario === "release-notes") return;
		const text = await ctl.waitFor(
			new RegExp(`${RELEASE_NOTES.source}|${PROMPT.source}`),
			120_000,
		);
		if (RELEASE_NOTES.test(text)) {
			await ctl.sleep(300);
			ctl.send("n\r");
		}
	},
	scenarios: SCENARIOS,
};

if (isMain(import.meta.url)) void runProfileCli(aiderProfile);
