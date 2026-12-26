import type { AgentAdapter } from "../types.js";
import { claudeAdapter } from "./claude.js";
import { codexAdapter } from "./codex.js";
import { geminiAdapter } from "./gemini.js";
import { genericAdapter } from "./generic.js";
import { MORE_AGENT_ADAPTERS } from "./more.js";
import { qwenAdapter } from "./qwen.js";

// One entry per supported agent CLI. Adding a CLI = one adapter file, one
// line here, and recordings under the benchmark corpus that prove it.
export const AGENT_ADAPTERS: readonly AgentAdapter[] = [
	claudeAdapter,
	codexAdapter,
	...MORE_AGENT_ADAPTERS,
	geminiAdapter,
	qwenAdapter,
];

export { genericAdapter };

export function adapterById(id: string): AgentAdapter | null {
	return AGENT_ADAPTERS.find((a) => a.id === id) ?? null;
}

// The binary must sit in command position (start, or after a path
// separator) and end at whitespace or end of string, so `claude-helper` and
// `npm run agent` do not match.
function commandBinary(command: string): string | null {
	const m = /^\s*(?:\S*[/\\])?([A-Za-z0-9._-]+)(?=\s|$)/.exec(command);
	return m ? m[1].toLowerCase() : null;
}

/** Pick the adapter for a process; the generic fallback when none matches. */
export function resolveAdapter(
	command: string | null | undefined,
	title?: string | null,
): AgentAdapter {
	if (command) {
		const bin = commandBinary(command);
		const hit = AGENT_ADAPTERS.find((a) => bin && a.binaries.includes(bin));
		if (hit) return hit;
	}
	if (title) {
		const hit = AGENT_ADAPTERS.find((a) => a.titlePattern?.test(title));
		if (hit) return hit;
	}
	return genericAdapter;
}
