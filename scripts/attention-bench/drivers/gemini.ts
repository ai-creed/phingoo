// Records Gemini CLI sessions for the attention benchmark.
//
//   npx tsx --tsconfig scripts/tsconfig.tsx.json \
//     scripts/attention-bench/drivers/gemini.ts --versions 0.70.0 --count 12
//
// Tier: `scripted-model` (real `gemini` binary, scripted Gemini API stand-in)
// and `no-login` for the sign-in screen. Install the versions side by side:
//   npm i --prefix $PHINGOO_BENCH_SCRATCH/gemini/<ver> @google/gemini-cli@<ver>
import path from "node:path";
import { startGeminiMock } from "../mock-llm/gemini.js";
import { SCENARIOS } from "./gemini-scenarios.js";
import { type CliProfile, SCRATCH, mainFor } from "./gemini-shared.js";

export const GEMINI_VERSIONS = ["0.54.4", "0.62.0", "0.70.0", "0.74.1"];

export const geminiProfile: CliProfile = {
	cli: "gemini",
	binary: (version) =>
		path.join(SCRATCH, "gemini", version, "node_modules", ".bin", "gemini"),
	dotDir: ".gemini",
	tools: {
		shell: "run_shell_command",
		write: "write_file",
		edit: "replace",
		read: "read_file",
		list: "list_directory",
	},
	// A lone ESC byte is not taken as Escape in a bare pty; the kitty
	// keyboard-protocol form is, on every version tried.
	escKey: "\x1b[27u",
	startMock: startGeminiMock,
	env: (origin) => ({
		GEMINI_API_KEY: "phingoo-bench-dummy-key",
		GOOGLE_GEMINI_BASE_URL: origin,
	}),
	settings: (o) => ({
		security: {
			...(o.auth ? { auth: { selectedType: "gemini-api-key" } } : {}),
			folderTrust: { enabled: o.folderTrust },
		},
		general: {
			// The CLI would otherwise `npm install -g` its newest version.
			disableAutoUpdate: true,
			disableUpdateNag: true,
			enableAutoUpdate: false,
			enableAutoUpdateNotification: false,
		},
		privacy: { usageStatisticsEnabled: false },
		...(o.hooks
			? {
					hooksConfig: { enabled: true, notifications: o.hookNotifications },
					hooks: o.hooks,
				}
			: {}),
		...o.extra,
	}),
	hookEvents: [
		"SessionStart",
		"SessionEnd",
		"BeforeAgent",
		"AfterAgent",
		"BeforeTool",
		"AfterTool",
		"Notification",
	],
	hookLabel(name, data, turn) {
		switch (name) {
			case "SessionStart":
				return { state: "done", basis: "hook.SessionStart" };
			case "BeforeAgent":
				return { state: "working", basis: "hook.BeforeAgent" };
			case "AfterAgent":
				// AfterAgent also fires when the turn died on an API error.
				return turn.failed
					? { state: "failed", basis: "hook.AfterAgent+model.fatal-error" }
					: { state: "done", basis: "hook.AfterAgent" };
			case "Notification":
				return data.notification_type === "ToolPermission"
					? { state: "waiting", basis: "hook.Notification.ToolPermission" }
					: null;
			default:
				return null;
		}
	},
	args: {
		shell: (command, description) => ({ command, description }),
		write: (file, content) => ({ file_path: file, content }),
		edit: (file, before, after) => ({
			file_path: file,
			instruction: "Switch the deployment region.",
			old_string: before,
			new_string: after,
		}),
		read: (file) => ({ file_path: file }),
		list: (dir) => ({ dir_path: dir }),
	},
	readyPattern: /Type your message/,
};

void mainFor(geminiProfile, SCENARIOS, GEMINI_VERSIONS);
