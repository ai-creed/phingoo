export type HookTargetId = "claude" | "codex" | "gemini" | "qwen";

export type HookInstallAction = "install" | "uninstall";

export type PlannedFile = {
	/** Absolute path of the config file (symlinks resolved). */
	path: string;
	/** Content before; null when the file does not exist. */
	before: string | null;
	/** Content after; null means the file is (or stays) absent. */
	after: string | null;
	changed: boolean;
	/** Line diff of the change; "" when nothing changes. */
	diff: string;
	/** Set when the file could not be safely edited. It is then left untouched. */
	error: string | null;
};

export type TargetReport = {
	target: HookTargetId;
	label: string;
	status: "changed" | "unchanged" | "skipped" | "error";
	/** Why it was skipped / what went wrong / what to know. */
	notes: string[];
	files: PlannedFile[];
	/** Backups written by this run (empty in dry-run). */
	backups: string[];
};

export type HookInstallReport = {
	action: HookInstallAction;
	dryRun: boolean;
	targets: TargetReport[];
};

export type HookInstallOptions = {
	home?: string;
	env?: Record<string, string | undefined>;
	/** Report what would change, write nothing. */
	dryRun?: boolean;
	/** Default: every supported CLI whose config directory exists. */
	targets?: readonly HookTargetId[];
	/** Install even when the CLI's config directory does not exist yet. */
	force?: boolean;
	/**
	 * Installed CLI versions ("2.1.358"); events that only newer versions
	 * accept are left out when the version is unknown or older.
	 */
	versions?: Partial<Record<HookTargetId, string | null>>;
	now?: () => number;
};

/** Result of planning one file's edit, before any I/O. */
export type EditPlan =
	| { ok: true; after: string | null }
	| { ok: false; error: string };
