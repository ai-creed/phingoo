import { resolve } from "node:path";
import { readEnv } from "../../../shared/env/read-env.js";
import { isInsideGitWorktree } from "./outside-git.js";

export type AttentionEvalConfig = {
	dir: string;
	maxBytes: number;
	retentionDays: 7;
};

export const RETENTION_DAYS = 7;
const MIB = 1024 * 1024;
const DEFAULT_MAX_MB = 200;

export type CaptureFolderOptions = {
	env: Record<string, string | undefined>;
	isPackaged: boolean;
	defaultDir: string;
};

/** Packaged builds must never write to or clean up a folder selected by the environment. */
export function captureFolder(o: CaptureFolderOptions): string {
	if (o.isPackaged) return resolve(o.defaultDir);
	return resolve(readEnv("ATTENTION_EVAL_DIR", o.env) || o.defaultDir);
}

/** `undefined` means nothing is captured. */
export function resolveAttentionEvalConfig(
	o: CaptureFolderOptions & {
		enabled?: boolean;
		warn?: (message: string) => void;
	},
): AttentionEvalConfig | undefined {
	const enabled =
		o.enabled ?? (!o.isPackaged && readEnv("ATTENTION_EVAL", o.env) === "1");
	if (!enabled) return undefined;
	const dir = captureFolder(o);
	if (isInsideGitWorktree(dir)) {
		(o.warn ?? console.warn)(
			"attention capture is off: its folder is inside a Git worktree; set PHINGOO_ATTENTION_EVAL_DIR to a folder outside one",
		);
		return undefined;
	}
	const mb = o.isPackaged
		? DEFAULT_MAX_MB
		: Number(readEnv("ATTENTION_EVAL_MAX_MB", o.env));
	const maxMb = Number.isFinite(mb) && mb > 0 ? mb : DEFAULT_MAX_MB;
	return {
		dir,
		maxBytes: Math.floor(maxMb * MIB),
		retentionDays: RETENTION_DAYS,
	};
}
