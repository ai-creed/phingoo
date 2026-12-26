import { claudeTranscriptParser } from "./claude.js";
import { codexTranscriptParser } from "./codex.js";
import type { TranscriptParser } from "./types.js";

export * from "./types.js";
export { parseClaudeTranscriptLine } from "./claude.js";
export { parseCodexRolloutLine } from "./codex.js";

/** Keyed by the usage scanner's provider ids, whose roots these files live in. */
export const TRANSCRIPT_PARSERS: Readonly<Record<string, TranscriptParser>> = {
	claude: claudeTranscriptParser,
	codex: codexTranscriptParser,
};
