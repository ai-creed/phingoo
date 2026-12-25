// Cline CLI (`cline`) TUI with the "openai-compatible" provider pointed at the
// scripted Chat Completions server. Tier: scripted-model.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type CliProfile, isMain, runProfileCli } from "./scripted-kit.js";

const PROMO = /Press Enter to open, any other key to close/;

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
	async startup(ctl) {
		// A subscription promo covers the input box on first run.
		try {
			await ctl.waitFor(PROMO, 45_000);
			await ctl.sleep(300);
			ctl.send("\x1b");
			await ctl.sleep(800);
		} catch {
			// no promo in this version
		}
	},
};

if (isMain(import.meta.url)) void runProfileCli(clineProfile);
