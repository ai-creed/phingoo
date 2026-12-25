import type { AgentAdapter } from "../types.js";
import { aiderAdapter } from "./aider.js";
import { clineAdapter } from "./cline.js";
import { copilotAdapter } from "./copilot.js";
import { crushAdapter } from "./crush.js";
import { kiloAdapter } from "./kilo.js";
import { opencodeAdapter } from "./opencode.js";

// Adapters for the wider set of agent CLIs (everything except Claude Code,
// Codex, Gemini CLI and Qwen Code). One line per CLI.
export const MORE_AGENT_ADAPTERS: readonly AgentAdapter[] = [
	opencodeAdapter,
	copilotAdapter,
	aiderAdapter,
	crushAdapter,
	clineAdapter,
	kiloAdapter,
];
