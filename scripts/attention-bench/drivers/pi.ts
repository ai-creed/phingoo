// pi (`@mariozechner/pi-coding-agent`) with a custom provider in models.json
// pointed at the scripted Chat Completions server. Tier: scripted-model.
// pi has no permission prompts: it never waits on the user mid-turn.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type CliProfile, isMain, runProfileCli } from "./scripted-kit.js";

export const piProfile: CliProfile = {
	cli: "pi",
	tier: "scripted-model",
	mock: "openai-chat",
	launch(ctx) {
		const agentDir = path.join(ctx.homeDir, "agent");
		mkdirSync(agentDir, { recursive: true });
		writeFileSync(
			path.join(agentDir, "models.json"),
			JSON.stringify({
				providers: {
					mock: {
						baseUrl: `${ctx.origin}/v1`,
						apiKey: "sk-mock",
						api: "openai-completions",
						models: [
							{
								id: "scripted-model",
								name: "Scripted",
								reasoning: false,
								input: ["text"],
								contextWindow: 128000,
								maxTokens: 8192,
								cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
							},
						],
					},
				},
			}),
		);
		return {
			command: path.join(ctx.installDir, "node_modules/.bin/pi"),
			args: ["--provider", "mock", "--model", "scripted-model"],
			env: { PI_CODING_AGENT_DIR: agentDir },
		};
	},
	tools: {
		shell: (command) => ({ name: "bash", args: { command } }),
		read: (file) => ({ name: "read", args: { path: file } }),
	},
	screens: {
		ready: /^(?![\s\S]*Working\.\.\.)[\s\S]*─{20,}\n[\s\S]*─{20,}/,
		permission: /(?!)/,
	},
	keys: { submit: "\r", approve: "\r", deny: "\x1b", cancel: "\x1b" },
	denyEndsTurn: false,
	shellIsGated: false,
	startupTimeoutMs: 90_000,
};

if (isMain(import.meta.url)) void runProfileCli(piProfile);
