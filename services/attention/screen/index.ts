import type { AttentionProvider, ScreenReader } from "../types.js";
import { claudeReader } from "./claude.js";
import { codexReader } from "./codex.js";

const READERS: Record<AttentionProvider, ScreenReader> = {
	claude: claudeReader,
	codex: codexReader,
};

export function readerFor(provider: AttentionProvider): ScreenReader {
	return READERS[provider];
}
