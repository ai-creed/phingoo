import { readFileSync } from "node:fs";
import path from "node:path";
import { CORPUS_ROOT, type SessionMeta } from "./format.js";

// The split is decided before a session is recorded, from its repository
// name and CLI version alone, so nobody chooses where a recording goes
// after seeing it. Held-out = the newest recorded version of each CLI
// (listed in split.json) plus every repository whose name hashes into the
// held-out share. Adapter authors never read `heldout/`.
type SplitConfig = {
	heldoutVersions: Record<string, string[]>;
	heldoutRepoShare: number; // 0..1
};

export function fnv1a(text: string): number {
	let h = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) {
		h ^= text.charCodeAt(i);
		h = Math.imul(h, 0x01000193);
	}
	return h >>> 0;
}

export function loadSplit(repoRoot: string): SplitConfig {
	return JSON.parse(
		readFileSync(path.join(repoRoot, CORPUS_ROOT, "split.json"), "utf8"),
	) as SplitConfig;
}

export function splitOf(
	meta: Pick<SessionMeta, "cli" | "cliVersion" | "repo">,
	config: SplitConfig,
): "corpus" | "heldout" {
	if (config.heldoutVersions[meta.cli]?.includes(meta.cliVersion)) {
		return "heldout";
	}
	const bucket = (fnv1a(meta.repo) % 1000) / 1000;
	return bucket < config.heldoutRepoShare ? "heldout" : "corpus";
}

export function sessionDir(
	repoRoot: string,
	meta: Pick<SessionMeta, "id" | "cli" | "cliVersion" | "repo">,
	config: SplitConfig,
): string {
	return path.join(
		repoRoot,
		CORPUS_ROOT,
		splitOf(meta, config),
		meta.cli,
		meta.cliVersion,
		meta.id,
	);
}
