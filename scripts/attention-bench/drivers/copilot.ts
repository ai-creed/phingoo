// GitHub Copilot CLI (`@github/copilot`) in BYOK + offline mode against the
// scripted Chat Completions server. Tier: scripted-model. Hooks: a hook file
// in $COPILOT_HOME/hooks that pipes every event to `hook-logger.mjs`.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	type CliProfile,
	type ScenarioDef,
	isMain,
	runProfileCli,
} from "./scripted-kit.js";

const HOOK_LOGGER = path.join(
	path.dirname(fileURLToPath(import.meta.url)),
	"hook-logger.mjs",
);

export const COPILOT_HOOK_EVENTS = [
	"sessionStart",
	"sessionEnd",
	"userPromptSubmitted",
	"preToolUse",
	"postToolUse",
	"postToolUseFailure",
	"agentStop",
	"subagentStop",
	"errorOccurred",
	"permissionRequest",
	"notification",
] as const;

const TRUST = /Do you trust the files in this folder\?/;

// First run in an untrusted folder: the trust dialog is forced by the fresh
// $COPILOT_HOME, the driver answers it after a human-like pause.
const trustScenario: ScenarioDef = {
	name: "trust-dialog",
	weight: 2,
	plan: (rng) => ({
		steps: [
			{
				thinkMs: rng.int(1000, 4000),
				text: "Hello! Ready when you are.",
				streamMs: 800,
				tag: "final",
			},
		],
		async run(kit) {
			// `startup` left the dialog open for this scenario.
			await kit.ctl.waitFor(TRUST, 60_000);
			kit.label("waiting", "driver.forced-trust-dialog");
			await kit.ctl.sleep(rng.int(2000, 20_000));
			kit.ctl.send("\r");
			kit.label("done", "driver.answered-trust-dialog");
			await kit.idle(rng.int(20_000, 60_000));
			await kit.prompt("Say hello");
			await kit.stepSent(0);
			await kit.idle(rng.int(20_000, 50_000));
		},
	}),
};

export const copilotProfile: CliProfile = {
	cli: "copilot",
	tier: "scripted-model",
	mock: "openai-chat",
	launch(ctx) {
		const copilotHome = path.join(ctx.homeDir, ".copilot");
		mkdirSync(path.join(copilotHome, "hooks"), { recursive: true });
		const hooks: Record<string, unknown[]> = {};
		for (const event of COPILOT_HOOK_EVENTS) {
			hooks[event] = [
				{
					type: "command",
					bash: `node ${JSON.stringify(HOOK_LOGGER)} ${event}`,
				},
			];
		}
		writeFileSync(
			path.join(copilotHome, "hooks", "phingoo-bench.json"),
			JSON.stringify({ version: 1, hooks }),
		);
		return {
			command: path.join(ctx.installDir, "node_modules/.bin/copilot"),
			args: [],
			env: {
				COPILOT_HOME: copilotHome,
				COPILOT_OFFLINE: "true",
				COPILOT_PROVIDER_BASE_URL: `${ctx.origin}/v1`,
				COPILOT_PROVIDER_API_KEY: "sk-mock",
				COPILOT_MODEL: "gpt-4o",
				PHINGOO_EVENTS_FILE: ctx.eventsFile,
			},
			unsetEnv: ["GH_TOKEN", "GITHUB_TOKEN", "COPILOT_GITHUB_TOKEN"],
		};
	},
	tools: {
		shell: (command) => ({
			name: "bash",
			args: { command, description: "Run a shell command" },
		}),
		read: (file, repoDir) => ({
			name: "view",
			args: { path: path.join(repoDir, file) },
		}),
	},
	screens: {
		ready: /\/ commands · \? help|\? help/,
		permission: /Do you want to run this command\?/,
	},
	keys: {
		submit: "\r",
		approve: "\r",
		// Esc on the dialog = "No" and stops the turn.
		deny: "\x1b",
		cancel: "\x03",
	},
	denyEndsTurn: true,
	shellIsGated: true,
	async startup(ctl, ctx) {
		if (ctx.scenario === "trust-dialog") return;
		await ctl.waitFor(TRUST, 60_000);
		await ctl.sleep(400);
		ctl.send("\r");
	},
	extraScenarios: [trustScenario],
};

if (isMain(import.meta.url)) void runProfileCli(copilotProfile);
