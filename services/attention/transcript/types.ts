import type { AgentSignal } from "../detector/types.js";

/**
 * One transcript line, as far as the attention detector cares. Parsers are
 * pure (line in, entry out): no file access, no clock.
 */
export type TranscriptEntry = {
	/** Null when the line only carries identity (session id, cwd). */
	signal: AgentSignal | null;
	sessionId: string | null;
	cwd: string | null;
};

export type TranscriptParser = {
	/** Cheap pre-JSON.parse gate: most lines are token accounting. */
	keep(line: string): boolean;
	parse(line: string): TranscriptEntry | null;
};

export function clip(v: unknown, max = 240): string | null {
	if (typeof v !== "string") return null;
	const t = v.replace(/\s+/g, " ").trim();
	if (t === "") return null;
	return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}
