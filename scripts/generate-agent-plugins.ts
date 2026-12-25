// Regenerates the hook files of the marketplace plugins under
// `agent-plugins/` from the SAME command builder the in-app installer uses,
// so a plugin and the installer can never drift apart.
//
//   npx tsx --tsconfig scripts/tsconfig.tsx.json scripts/generate-agent-plugins.ts
//
// tests/unit/attention/agent-plugins.test.ts fails when the checked-in files
// differ from what this produces.
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildStdinHookCommand } from "../services/attention/hook-command.js";
import {
	claudeEvents,
	CODEX_HOOK_EVENTS,
	CODEX_HOOK_TIMEOUT_SEC,
	GEMINI_HOOK_EVENTS,
} from "../services/attention/hook-installer/targets.js";

/** The newest Claude Code the full event list was run against. */
export const CLAUDE_PLUGIN_MIN_VERSION = "2.1.358";

function hooksFile(
	cli: string,
	events: readonly string[],
	extra: Record<string, unknown>,
	reply: string | null,
	description: string,
): string {
	const hooks: Record<string, unknown> = {};
	for (const event of events) {
		hooks[event] = [
			{
				hooks: [
					{
						type: "command",
						command: buildStdinHookCommand({ cli, event, reply }),
						...extra,
					},
				],
			},
		];
	}
	return `${JSON.stringify({ description, hooks }, null, "\t")}\n`;
}

const DESCRIPTION =
	"Appends one line per agent lifecycle event to ~/.phingoo/attention/spool/ so Phingoo (or phingoo-notify) can tell when this agent needs you. Local file only; nothing leaves the machine.";

export function generatedPluginFiles(): Record<string, string> {
	return {
		"claude-code/hooks/hooks.json": hooksFile(
			"claude",
			claudeEvents(CLAUDE_PLUGIN_MIN_VERSION),
			{ timeout: 5 },
			null,
			DESCRIPTION,
		),
		"codex/hooks/hooks.json": hooksFile(
			"codex",
			CODEX_HOOK_EVENTS,
			{ timeout: CODEX_HOOK_TIMEOUT_SEC },
			null,
			DESCRIPTION,
		),
		"gemini-cli/hooks/hooks.json": hooksFile(
			"gemini",
			GEMINI_HOOK_EVENTS,
			{ name: "phingoo-attention", timeout: 5000 },
			"{}",
			DESCRIPTION,
		),
	};
}

const self = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === self) {
	const root = path.resolve(path.dirname(self), "..", "agent-plugins");
	for (const [rel, text] of Object.entries(generatedPluginFiles())) {
		writeFileSync(path.join(root, rel), text);
		console.log(`wrote agent-plugins/${rel}`);
	}
}
