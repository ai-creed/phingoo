// Cline CLI (`cline`) TUI with the "openai-compatible" provider pointed at the
// scripted Chat Completions server. Tier: scripted-model.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { RecorderControl } from "../lib/recorder.js";
import {
	type CliProfile,
	type ScenarioDef,
	isMain,
	runProfileCli,
} from "./scripted-kit.js";

const PROMO = /Press Enter to open, any other key to close/;
const TRUST = /Do you trust the files in this folder\?/;
const FIRST_RUN = new RegExp(`${PROMO.source}|${TRUST.source}`);

/** A subscription promo covers the input box on first run. */
async function dismissPromo(ctl: RecorderControl): Promise<void> {
	try {
		await ctl.waitFor(PROMO, 30_000);
		await ctl.sleep(300);
		ctl.send("\x1b");
		await ctl.sleep(800);
	} catch {
		// no promo in this version
	}
}

// The folder-trust dialog, where a version has one: labelled from the moment
// the driver has seen it until it presses Enter after a human-like pause.
// On versions without the dialog this is a plain text turn.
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
			let asked = false;
			try {
				asked = TRUST.test(await kit.ctl.waitFor(FIRST_RUN, 45_000));
			} catch {
				// neither dialog in this version
			}
			if (asked) {
				kit.label("waiting", "driver.forced-trust-dialog");
				await kit.ctl.sleep(rng.int(2000, 20_000));
				kit.label("unknown", "driver.answered-trust-dialog");
				kit.ctl.send("\r");
			}
			await dismissPromo(kit.ctl);
			await kit.prompt("Say hello");
			await kit.stepSent(0);
			await kit.idle(rng.int(20_000, 50_000));
		},
	}),
};

export const clineProfile: CliProfile = {
	cli: "cline",
	tier: "scripted-model",
	mock: "openai-chat",
	isAux: (body) => !Array.isArray(body.tools) || body.tools.length === 0,
	launch(ctx) {
		const dataDir = path.join(ctx.homeDir, "data");
		mkdirSync(path.join(dataDir, "settings"), { recursive: true });
		// Same file `cline auth -p openai-compatible -k … -m … -b …` writes.
		writeFileSync(
			path.join(dataDir, "settings", "providers.json"),
			JSON.stringify({
				version: 1,
				lastUsedProvider: "openai-compatible",
				modes: {},
				providers: {
					"openai-compatible": {
						settings: {
							provider: "openai-compatible",
							apiKey: "sk-mock",
							model: "scripted-model",
							baseUrl: `${ctx.origin}/v1`,
						},
						updatedAt: new Date().toISOString(),
						tokenSource: "manual",
					},
				},
			}),
		);
		return {
			command: process.execPath,
			args: [
				path.join(ctx.installDir, "node_modules/cline/bin/cline"),
				"-i",
				"--auto-approve",
				"false",
				"--config",
				path.join(ctx.homeDir, "cfg"),
				"--data-dir",
				dataDir,
			],
		};
	},
	tools: {
		shell: (command) => ({
			name: "run_commands",
			args: { commands: [command] },
		}),
		read: (file, repoDir) => ({
			name: "read_files",
			args: { files: [{ path: path.join(repoDir, file) }] },
		}),
	},
	screens: {
		ready:
			/^(?![\s\S]*esc to cancel)[\s\S]*(?:What can I do for you\?|Ask anything\.\.\.)/,
		permission: /Cline needs permission|Approve tool call\?/,
	},
	keys: {
		submit: "\r",
		approve: "y",
		deny: "n",
		cancel: "\x1b",
	},
	denyEndsTurn: false,
	shellIsGated: true,
	startupTimeoutMs: 90_000,
	async startup(ctl, ctx) {
		if (ctx.scenario === "trust-dialog") return;
		// Newer builds ask whether the folder is trusted before anything else.
		try {
			const seen = await ctl.waitFor(FIRST_RUN, 45_000);
			if (TRUST.test(seen)) {
				await ctl.sleep(400);
				ctl.send("\r");
			}
		} catch {
			return; // neither dialog in this version
		}
		await dismissPromo(ctl);
	},
	extraScenarios: [trustScenario],
};

if (isMain(import.meta.url)) void runProfileCli(clineProfile);
