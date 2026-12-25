import { normalizeCodexHook } from "./detector/hooks/codex.js";
import { normalizeGeminiHook } from "./detector/hooks/gemini.js";
import {
	BUILTIN_HOOK_NORMALIZERS,
	type HookNormalizer,
} from "./hook-normalizers.js";

// The normalizer used for each CLI's spooled hook events.
//
// `detector/hooks/<cli>.ts` (benchmark-proven, owned by the detector group)
// wins wherever it exists; the built-in ones in hook-normalizers.ts cover the
// rest. Adding a CLI's proven normalizer = one import + one line here.
export const HOOK_NORMALIZERS: Readonly<Record<string, HookNormalizer>> = {
	...BUILTIN_HOOK_NORMALIZERS,
	codex: normalizeCodexHook,
	gemini: normalizeGeminiHook,
};
