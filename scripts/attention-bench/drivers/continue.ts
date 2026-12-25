// Continue CLI (`@continuedev/cli`, binary `cn`) with a local config.yaml whose
// model points at the scripted Chat Completions server. Tier: scripted-model.
import { writeFileSync } from "node:fs";
import path from "node:path";
import { type CliProfile, isMain, runProfileCli } from "./scripted-kit.js";

export const continueProfile: CliProfile = {
	cli: "continue",
	tier: "scripted-model",
	mock: "openai-chat",
	// Session titles are generated with a tool-free side request.
	isAux: (body) => !Array.isArray(body.tools) || body.tools.length === 0,
	launch(ctx) {
		const config = path.join(ctx.homeDir, "config.yaml");
		writeFileSync(
			config,
			[
				"name: bench",
				"version: 0.0.1",
				"schemaVersion: v1",
				"models:",
				"  - name: Scripted",
				"    provider: openai",
				"    model: scripted-model",
				`    apiBase: ${ctx.origin}/v1`,
				"    apiKey: sk-mock",
				"    roles:",
				"      - chat",
				"",
			].join("\n"),
		);
		return {
			command: path.join(ctx.installDir, "node_modules/.bin/cn"),
			args: ["--config", config],
			env: { CONTINUE_GLOBAL_DIR: path.join(ctx.homeDir, ".continue") },
		};
	},
	tools: {
		shell: (command) => ({ name: "Bash", args: { command } }),
		read: (file, repoDir) => ({
			name: "Read",
			args: { filepath: path.join(repoDir, file) },
		}),
	},
	screens: {
		ready: /^(?![\s\S]*esc to interrupt)[\s\S]*Ask anything, @ for context/,
		permission: /Would you like to continue\?/,
	},
	keys: {
		submit: "\r",
		approve: "\r",
		deny: "\x1b",
		cancel: "\x1b",
	},
	denyEndsTurn: true,
	shellIsGated: true,
	startupTimeoutMs: 90_000,
};

if (isMain(import.meta.url)) void runProfileCli(continueProfile);
