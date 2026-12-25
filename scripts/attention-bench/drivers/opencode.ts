// opencode (`opencode-ai`) against the scripted Chat Completions server.
// Tier: scripted-model. Hooks: the plugin bus (`opencode-plugin.mjs`).
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { type CliProfile, isMain, runProfileCli } from "./scripted-kit.js";

const PLUGIN = path.join(
	path.dirname(fileURLToPath(import.meta.url)),
	"opencode-plugin.mjs",
);

export const opencodeProfile: CliProfile = {
	cli: "opencode",
	tier: "scripted-model",
	mock: "openai-chat",
	// Title generation is a side request without tools.
	isAux: (body) => !Array.isArray(body.tools) || body.tools.length === 0,
	launch(ctx) {
		const config = path.join(ctx.homeDir, "opencode.json");
		writeFileSync(
			config,
			JSON.stringify({
				$schema: "https://opencode.ai/config.json",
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
			command: path.join(ctx.installDir, "node_modules/.bin/opencode"),
			args: [],
			env: {
				OPENCODE_CONFIG: config,
				XDG_CONFIG_HOME: path.join(ctx.homeDir, "config"),
				XDG_DATA_HOME: path.join(ctx.homeDir, "data"),
				XDG_CACHE_HOME: path.join(ctx.homeDir, "cache"),
				XDG_STATE_HOME: path.join(ctx.homeDir, "state"),
				// models.dev is not reachable here; use the bundled catalog.
				OPENCODE_DISABLE_MODELS_FETCH: "1",
				OPENCODE_DISABLE_AUTOUPDATE: "1",
				OPENCODE_DISABLE_LSP_DOWNLOAD: "1",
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
		// The footer hint is also there while a turn runs, so require that the
		// interrupt hint is NOT on screen.
		ready:
			/^(?![\s\S]*esc (?:again to )?interrupt)[\s\S]*(?:Ask anything|ctrl\+p)/,
		permission: /Permission required/,
	},
	keys: {
		submit: "\r",
		approve: "\r",
		// Allow once | Allow always | Reject
		deny: ["\x1b[C", "\x1b[C", "\r"],
		cancel: ["\x1b", "\x1b"],
	},
	denyEndsTurn: true,
	shellIsGated: true,
};

if (isMain(import.meta.url)) void runProfileCli(opencodeProfile);
