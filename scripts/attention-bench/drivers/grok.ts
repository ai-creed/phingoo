// Grok CLI (`@vibe-kit/grok-cli`) with GROK_BASE_URL pointed at the scripted
// Chat Completions server. Tier: scripted-model.
import path from "node:path";
import { type CliProfile, isMain, runProfileCli } from "./scripted-kit.js";

export const grokProfile: CliProfile = {
	cli: "grok",
	tier: "scripted-model",
	mock: "openai-chat",
	launch(ctx) {
		return {
			command: path.join(ctx.installDir, "node_modules/.bin/grok"),
			args: [],
			env: {
				GROK_BASE_URL: `${ctx.origin}/v1`,
				GROK_API_KEY: "sk-mock",
			},
		};
	},
	tools: {
		shell: (command) => ({ name: "bash", args: { command } }),
		read: (file) => ({ name: "view_file", args: { path: file } }),
	},
	screens: {
		ready: /^(?![\s\S]*esc to interrupt)[\s\S]*❯ Ask me anything/,
		permission: /Do you want to proceed with this operation\?/,
	},
	keys: {
		submit: "\r",
		approve: "\r",
		// 1 Yes · 2 Yes, don't ask again · 3 No · 4 No, with feedback
		deny: ["\x1b[B", "\x1b[B", "\r"],
		cancel: "\x1b",
	},
	denyEndsTurn: false,
	shellIsGated: true,
	startupTimeoutMs: 90_000,
};

if (isMain(import.meta.url)) void runProfileCli(grokProfile);
