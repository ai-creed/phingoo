import type { AgentAdapter } from "../types.js";
import { aiderAdapter } from "./aider.js";
import { ampAdapter } from "./amp.js";
import { antigravityAdapter } from "./antigravity.js";
import { auggieAdapter } from "./auggie.js";
import { clineAdapter } from "./cline.js";
import { continueAdapter } from "./continue.js";
import { copilotAdapter } from "./copilot.js";
import { crushAdapter } from "./crush.js";
import { cursorAdapter } from "./cursor.js";
import { droidAdapter } from "./droid.js";
import { grokAdapter } from "./grok.js";
import { kiloAdapter } from "./kilo.js";
import { opencodeAdapter } from "./opencode.js";
import { piAdapter } from "./pi.js";

// Adapters for the wider set of agent CLIs (everything except Claude Code,
// Codex, Gemini CLI and Qwen Code). One line per CLI.
export const MORE_AGENT_ADAPTERS: readonly AgentAdapter[] = [
	opencodeAdapter,
	copilotAdapter,
	aiderAdapter,
	crushAdapter,
	clineAdapter,
	kiloAdapter,
	continueAdapter,
	piAdapter,
	grokAdapter,
	ampAdapter,
	auggieAdapter,
	droidAdapter,
	antigravityAdapter,
	cursorAdapter,
];
