// Kilo Code CLI (`@kilocode/cli`, an opencode fork) against the scripted
// Chat Completions server. Tier: scripted-model. Hooks: the same plugin bus
// as opencode (`opencode-plugin.mjs`).
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { type CliProfile, isMain, runProfileCli } from "./scripted-kit.js";

const PLUGIN = path.join(
	path.dirname(fileURLToPath(import.meta.url)),
	"opencode-plugin.mjs",
);

export const kiloProfile: CliProfile = {
	cli: "kilo",
	tier: "scripted-model",
	mock: "openai-chat",
	isAux: (body) => !Array.isArray(body.tools) || body.tools.length === 0,
	launch(ctx) {
		const config = path.join(ctx.homeDir, "kilo.json");
		writeFileSync(
			config,
			JSON.stringify({
				model: "mock/scripted-model",
				autoupdate: false,
				share: "disabled",
				permission: { bash: "ask", edit: "ask" },
				plugin: [pathToFileURL(PLUGIN).href],
				provider: {
					mock: {
						npm: "@ai-sdk/openai-compatible",
						name: "Mock",
						options: { baseURL: `${ctx.origin}/v1`, apiKey: "sk-mock" },
						models: {
							"scripted-model": {
								name: "Scripted",
								tool_call: true,
								limit: { context: 128000, output: 8192 },
							},
						},
					},
				},
			}),
		);
		return {
			command: path.join(ctx.installDir, "node_modules/.bin/kilo"),
			args: [],
			env: {
				KILO_CONFIG: config,
				OPENCODE_CONFIG: config,
				XDG_CONFIG_HOME: path.join(ctx.homeDir, "config"),
				XDG_DATA_HOME: path.join(ctx.homeDir, "data"),
				XDG_CACHE_HOME: path.join(ctx.homeDir, "cache"),
				XDG_STATE_HOME: path.join(ctx.homeDir, "state"),
				KILO_DISABLE_MODELS_FETCH: "1",
				KILO_DISABLE_AUTOUPDATE: "1",
				KILO_DISABLE_LSP_DOWNLOAD: "1",
				OPENCODE_DISABLE_MODELS_FETCH: "1",
				OPENCODE_DISABLE_AUTOUPDATE: "1",
				OPENCODE_DISABLE_LSP_DOWNLOAD: "1",
				DO_NOT_TRACK: "1",
				PHINGOO_EVENTS_FILE: ctx.eventsFile,
			},
		};
	},
	tools: {
		shell: (command) => ({
			name: "bash",
			args: { command, description: "Run a shell command" },
		}),
		read: (file) => ({ name: "read", args: { filePath: file } }),
	},
	screens: {
		ready:
			/^(?![\s\S]*esc (?:again to )?interrupt)[\s\S]*(?:Ask anything|ctrl\+p)/,
		permission: /Permission required/i,
	},
	keys: {
		submit: "\r",
		approve: "\r",
		deny: ["\x1b[C", "\x1b[C", "\r"],
		cancel: ["\x1b", "\x1b"],
	},
	denyEndsTurn: true,
	// "Reject" opens a second dialog ("Reject permission — Tell Kilo what to
	// do differently") that the shared deny scenario does not answer, so its
	// labels would be wrong. Not recorded until the scenario handles it.
	skip: ["deny"],
	shellIsGated: true,
	startupTimeoutMs: 90_000,
};

if (isMain(import.meta.url)) void runProfileCli(kiloProfile);
