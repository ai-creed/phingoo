import { resolve } from "node:path";
import { readEnv } from "../../../shared/env/read-env.js";
import { isInsideGitWorktree } from "./outside-git.js";

export type AttentionEvalConfig = {
	dir: string;
	maxBytes: number;
	retentionDays: 7;
};

const MIB = 1024 * 1024;
const DEFAULT_MAX_MB = 200;

/** `undefined` means nothing is captured. */
export function resolveAttentionEvalConfig(o: {
	env: Record<string, string | undefined>;
	isPackaged: boolean;
	defaultDir: string;
	warn?: (message: string) => void;
}): AttentionEvalConfig | undefined {
	if (o.isPackaged || readEnv("ATTENTION_EVAL", o.env) !== "1") {
		return undefined;
	}
	const dir = resolve(readEnv("ATTENTION_EVAL_DIR", o.env) || o.defaultDir);
	if (isInsideGitWorktree(dir)) {
		(o.warn ?? console.warn)(
			"attention capture is off: its folder is inside a Git worktree; set PHINGOO_ATTENTION_EVAL_DIR to a folder outside one",
		);
		return undefined;
	}
	const mb = Number(readEnv("ATTENTION_EVAL_MAX_MB", o.env));
	const maxMb = Number.isFinite(mb) && mb > 0 ? mb : DEFAULT_MAX_MB;
	return { dir, maxBytes: Math.floor(maxMb * MIB), retentionDays: 7 };
}
