// On-disk format of one recorded agent session. One directory per session:
//
//   session.cast   asciicast v2: header line, then [t, "o"|"i"|"r", data]
//                  ("o" pty output, "i" keys the driver typed, "r" resize).
//                  `t` is seconds since `meta.startedAtMs`.
//   events.jsonl   ground-truth side channel, one JSON object per line:
//                  { ts, kind, name, data }. `ts` is epoch ms. Written by the
//                  agent's own hooks, by the scripted model server and by the
//                  driver. The detector never sees this file; labels are
//                  derived from it alone.
//   meta.json      SessionMeta below.
//
// Recordings can contain source code. Only sessions recorded on throwaway
// repositories created by the bench itself are committed.
export type SessionTier =
	// A real model drove the CLI through its real login.
	| "real-model"
	// The real CLI binary, driven by a scripted stand-in for the model API.
	// The rendered screen is real; the conversation is not. Useful to build
	// and regression-test adapters; never counted as proof of accuracy.
	| "scripted-model"
	// The real CLI with no login: only its onboarding / sign-in screens.
	| "no-login";

export type SessionMeta = {
	id: string;
	cli: string; // adapter id: "claude", "codex", ...
	cliVersion: string;
	tier: SessionTier;
	/** Name of the repository the agent worked in (split key). */
	repo: string;
	scenario: string;
	command: string;
	cols: number;
	rows: number;
	startedAtMs: number;
	durationSec: number;
	exitCode: number | null;
	/** "phingoo" = launched in a Phingoo-like pty; "external" = any terminal. */
	origin: "phingoo" | "external";
};

export type SessionEvent = {
	ts: number;
	kind: "hook" | "model" | "driver" | "transcript" | "exit";
	name: string;
	data?: unknown;
};

export type CastEvent = [number, "o" | "i" | "r", string];

export const CORPUS_ROOT = "benchmarks/attention";
