import { homedir } from "node:os";
import { join } from "node:path";

// Where the zero-token hook events land. This must be a location a one-line
// shell hook can compute with nothing but `$HOME`, on every OS and from every
// terminal, so it is NOT Electron's userData: marketplace plugins and the
// standalone notifier write here too, with or without the app installed.
export const ATTENTION_DIR_ENV = "PHINGOO_ATTENTION_DIR";

export type PathEnv = {
	home?: string;
	env?: Record<string, string | undefined>;
};

export function attentionDir(opts: PathEnv = {}): string {
	const override = (opts.env ?? process.env)[ATTENTION_DIR_ENV];
	if (override) return override;
	return join(opts.home ?? homedir(), ".phingoo", "attention");
}

export function spoolDir(opts: PathEnv = {}): string {
	return join(attentionDir(opts), "spool");
}

export function spoolFile(cli: string, opts: PathEnv = {}): string {
	return join(spoolDir(opts), `${cli}.jsonl`);
}

export function installerStateFile(opts: PathEnv = {}): string {
	return join(attentionDir(opts), "hook-installer", "state.json");
}

export function installerBackupDir(opts: PathEnv = {}): string {
	return join(attentionDir(opts), "hook-installer", "backups");
}
