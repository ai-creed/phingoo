// Records Qwen Code sessions for the attention benchmark.
//
//   npx tsx --tsconfig scripts/tsconfig.tsx.json \
//     scripts/attention-bench/drivers/qwen.ts --versions 0.30.9 --count 12
//
// Tier: `scripted-model` (real `qwen` binary, scripted OpenAI-compatible
// stand-in) and `no-login` for the provider picker. Install side by side:
//   npm i --prefix $PHINGOO_BENCH_SCRATCH/qwen/<ver> @qwen-code/qwen-code@<ver>
import path from "node:path";
import { startOpenAiChatMock } from "../mock-llm/openai-chat.js";
import { SCENARIOS } from "./gemini-scenarios.js";
import { type CliProfile, SCRATCH, mainFor } from "./gemini-shared.js";

export const QWEN_VERSIONS = ["0.29.10", "0.30.9", "0.31.1"];

type ChatBody = {
	messages?: { role?: string; content?: unknown }[];
};

/**
 * Qwen Code makes side requests after a turn (next-prompt suggestion,
 * memory extraction, session title). They must not consume scenario steps.
 */
export function isQwenAuxRequest(body: Record<string, unknown>): boolean {
	const messages = (body as ChatBody).messages ?? [];
	const system = JSON.stringify(messages[0]?.content ?? "");
	if (
		!system.startsWith('"You are Qwen Code') &&
		!system.includes("You are Qwen Code, an interactive CLI agent")
	) {
		return true;
	}
	const last = JSON.stringify(messages[messages.length - 1]?.content ?? "");
	return last.includes("[SUGGESTION MODE");
}

export const qwenProfile: CliProfile = {
	cli: "qwen",
	binary: (version) =>
		path.join(SCRATCH, "qwen", version, "node_modules", ".bin", "qwen"),
	dotDir: ".qwen",
	tools: {
		shell: "run_shell_command",
		write: "write_file",
		edit: "edit",
		read: "read_file",
		list: "list_directory",
	},
	escKey: "\x1b",
	startMock: startOpenAiChatMock,
	scenarioExtras: { isAux: isQwenAuxRequest, auxText: "run the checks again" },
	env: (origin) => ({
		OPENAI_API_KEY: "phingoo-bench-dummy-key",
		OPENAI_BASE_URL: `${origin}/v1`,
		OPENAI_MODEL: "scripted-model",
	}),
	settings: (o) => ({
		security: {
			...(o.auth ? { auth: { selectedType: "openai" } } : {}),
			folderTrust: { enabled: o.folderTrust },
		},
		general: {
			disableAutoUpdate: true,
			disableUpdateNag: true,
			enableAutoUpdate: false,
		},
		privacy: { usageStatisticsEnabled: false },
		// The default "auto" mode asks a classifier model about every tool
		// call; "default" asks the user, which is what we are recording.
		tools: { approvalMode: "default" },
		...(o.hooks ? { hooks: o.hooks } : {}),
		...o.extra,
	}),
	hookEvents: [
		"SessionStart",
		"SessionEnd",
		"UserPromptSubmit",
		"Stop",
		"StopFailure",
		"PreToolUse",
		"PostToolUse",
		"PostToolUseFailure",
		"Notification",
		"PermissionRequest",
	],
	hookLabel(name) {
		switch (name) {
			case "SessionStart":
				return { state: "done", basis: "hook.SessionStart" };
			case "UserPromptSubmit":
				return { state: "working", basis: "hook.UserPromptSubmit" };
			case "Stop":
				return { state: "done", basis: "hook.Stop" };
			case "StopFailure":
				return { state: "failed", basis: "hook.StopFailure" };
			case "PermissionRequest":
				return { state: "waiting", basis: "hook.PermissionRequest" };
			default:
				// `Notification idle_prompt` also fires between a model reply and
				// its tool call, so it is not a turn end.
				return null;
		}
	},
	args: {
		shell: (command, description) => ({
			command,
			description,
			is_background: false,
		}),
		write: (file, content) => ({ file_path: file, content }),
		edit: (file, before, after) => ({
			file_path: file,
			old_string: before,
			new_string: after,
		}),
		read: (file) => ({ file_path: file }),
		list: (dir) => ({ path: dir }),
	},
	readyPattern: /Type your message/,
};

void mainFor(qwenProfile, SCENARIOS, QWEN_VERSIONS);
