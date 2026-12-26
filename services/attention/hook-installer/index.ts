import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { installerBackupDir, installerStateFile } from "../attention-paths.js";
import { hasPhingooNotify } from "./codex-notify.js";
import { lineDiff } from "./diff.js";
import { hasPhingooJsonHooks } from "./json-hooks.js";
import { HOOK_TARGETS, type HookTarget } from "./targets.js";
import type {
	HookInstallAction,
	HookInstallOptions,
	HookInstallReport,
	HookTargetId,
	PlannedFile,
	TargetReport,
} from "./types.js";

export * from "./types.js";
export { HOOK_TARGETS } from "./targets.js";

// Installs / removes the Phingoo attention hooks in each agent CLI's
// user-level configuration.
//
// Guarantees (tests: tests/unit/attention/hook-installer/):
// - idempotent: installing twice writes nothing the second time;
// - additive: the user's hooks, unknown keys and key order are carried over;
//   a Codex `notify` the user already has is chained, not replaced;
// - exact removal: our entries carry a tag and only tagged entries are removed;
// - reversible to the byte: if the file is still exactly what we wrote,
//   uninstall puts back the exact bytes that were there before;
// - a backup is written before every write;
// - a file we cannot parse is reported and left untouched;
// - dry-run returns the same report, including diffs, and writes nothing.

type RestorePoint = {
	/** sha256 of the file as we left it. */
	installedSha256: string;
	/** Backup holding the pre-install bytes; null when the file did not exist. */
	originalBackup: string | null;
};

type InstallerState = { version: 1; files: Record<string, RestorePoint> };

const sha256 = (text: string): string =>
	createHash("sha256").update(text, "utf8").digest("hex");

function readText(path: string): string | null {
	try {
		return readFileSync(path, "utf8");
	} catch {
		return null;
	}
}

function resolvePath(path: string): string {
	// Dotfile managers symlink these files; edit the target, keep the link.
	try {
		return realpathSync(path);
	} catch {
		return path;
	}
}

function loadState(file: string): InstallerState {
	try {
		const parsed = JSON.parse(readFileSync(file, "utf8")) as InstallerState;
		if (parsed && parsed.version === 1 && parsed.files) return parsed;
	} catch {
		// first run, or unreadable: start clean (structural uninstall still works)
	}
	return { version: 1, files: {} };
}

function writeAtomic(path: string, text: string): void {
	mkdirSync(dirname(path), { recursive: true });
	let mode: number | undefined;
	try {
		mode = statSync(path).mode & 0o777;
	} catch {
		mode = undefined;
	}
	const tmp = join(
		dirname(path),
		`.${basename(path)}.phingoo-${process.pid}.tmp`,
	);
	writeFileSync(tmp, text, mode === undefined ? {} : { mode });
	renameSync(tmp, path);
}

function stamp(ms: number): string {
	return new Date(ms)
		.toISOString()
		.replace(/[-:]/g, "")
		.replace(/\.\d+Z$/, "Z");
}

const MAX_BACKUPS_PER_FILE = 20;

function writeBackup(
	dir: string,
	path: string,
	text: string,
	now: number,
): string {
	mkdirSync(dir, { recursive: true });
	const slug = path.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+/, "");
	let name = `${stamp(now)}-${slug}`;
	for (let i = 1; existsSync(join(dir, name)); i++) {
		name = `${stamp(now)}-${i}-${slug}`;
	}
	const full = join(dir, name);
	writeFileSync(full, text, { mode: 0o600 });
	const mine = readdirSync(dir)
		.filter((n) => n.endsWith(`-${slug}`))
		.sort();
	for (const old of mine.slice(
		0,
		Math.max(0, mine.length - MAX_BACKUPS_PER_FILE),
	)) {
		try {
			unlinkSync(join(dir, old));
		} catch {
			// best effort
		}
	}
	return full;
}

function hasOurs(path: string, text: string | null): boolean {
	return path.endsWith(".toml")
		? hasPhingooNotify(text)
		: hasPhingooJsonHooks(text);
}

function selectTargets(opts: HookInstallOptions): HookTarget[] {
	const ids = opts.targets ? new Set<HookTargetId>(opts.targets) : null;
	return HOOK_TARGETS.filter((t) => !ids || ids.has(t.id));
}

function run(
	action: HookInstallAction,
	opts: HookInstallOptions,
): HookInstallReport {
	const home = opts.home ?? homedir();
	const env = opts.env ?? process.env;
	const dryRun = opts.dryRun ?? false;
	const now = (opts.now ?? Date.now)();
	const stateFile = installerStateFile({ home, env });
	const backupDir = installerBackupDir({ home, env });
	const state = loadState(stateFile);
	let stateDirty = false;
	const targets: TargetReport[] = [];

	for (const target of selectTargets(opts)) {
		const version = opts.versions?.[target.id] ?? null;
		const report: TargetReport = {
			target: target.id,
			label: target.label,
			status: "unchanged",
			notes: [],
			files: [],
			backups: [],
		};
		targets.push(report);
		if (
			action === "install" &&
			!opts.force &&
			!existsSync(target.configDir(home, env))
		) {
			report.status = "skipped";
			report.notes.push(
				`${target.label} is not set up on this machine (${target.configDir(home, env)} does not exist).`,
			);
			continue;
		}
		if (action === "install") report.notes.push(...target.notes({ version }));

		for (const file of target.files({ home, env, version })) {
			const path = resolvePath(file.path);
			const before = readText(path);
			const restore = state.files[path];
			let after: string | null;
			let error: string | null = null;

			if (
				action === "uninstall" &&
				restore &&
				before !== null &&
				sha256(before) === restore.installedSha256
			) {
				// Untouched since we wrote it: put the original bytes back.
				after =
					restore.originalBackup === null
						? null
						: readText(restore.originalBackup);
				if (restore.originalBackup !== null && after === null) {
					// The backup is gone; fall back to removing our entries.
					const plan = file.plan(before, action);
					after = plan.ok ? plan.after : before;
					error = plan.ok ? null : plan.error;
				}
			} else {
				const plan = file.plan(before, action);
				after = plan.ok ? plan.after : before;
				error = plan.ok ? null : plan.error;
			}

			const changed = error === null && after !== before;
			const planned: PlannedFile = {
				path,
				before,
				after,
				changed,
				diff: changed ? lineDiff(before, after) : "",
				error,
			};
			report.files.push(planned);
			if (error) {
				report.status = "error";
				report.notes.push(`${path}: ${error}. The file was left untouched.`);
				continue;
			}
			if (!changed) {
				if (action === "uninstall" && restore && !hasOurs(path, before)) {
					delete state.files[path];
					stateDirty = true;
				}
				continue;
			}
			if (report.status !== "error") report.status = "changed";
			if (dryRun) continue;

			// The user (or the CLI itself) may have written the file since we
			// read it; never overwrite something we did not plan against.
			if (readText(path) !== before) {
				planned.error = "file changed while it was being edited";
				planned.changed = false;
				report.status = "error";
				report.notes.push(`${path}: changed during the edit; left untouched.`);
				continue;
			}
			let backup: string | null = null;
			if (before !== null) {
				backup = writeBackup(backupDir, path, before, now);
				report.backups.push(backup);
			}
			if (after === null) unlinkSync(path);
			else writeAtomic(path, after);

			if (action === "install") {
				const pristine = !hasOurs(path, before);
				if (pristine) {
					state.files[path] = {
						installedSha256: sha256(after ?? ""),
						originalBackup: backup,
					};
				} else if (
					restore &&
					before !== null &&
					sha256(before) === restore.installedSha256
				) {
					// Upgrading our own untouched install: same restore point.
					state.files[path] = {
						...restore,
						installedSha256: sha256(after ?? ""),
					};
				} else {
					// The user edited the file after an earlier install: there is
					// no byte-exact "before" any more; uninstall removes our entries.
					delete state.files[path];
				}
			} else {
				delete state.files[path];
			}
			stateDirty = true;
		}
	}

	if (stateDirty && !dryRun) {
		mkdirSync(dirname(stateFile), { recursive: true });
		writeAtomic(stateFile, `${JSON.stringify(state, null, "\t")}\n`);
	}
	return { action, dryRun, targets };
}

export function installHooks(opts: HookInstallOptions = {}): HookInstallReport {
	return run("install", opts);
}

export function uninstallHooks(
	opts: HookInstallOptions = {},
): HookInstallReport {
	return run("uninstall", opts);
}

export type HookStatus = {
	target: HookTargetId;
	label: string;
	present: boolean;
	installed: boolean;
	files: { path: string; installed: boolean }[];
};

/** Which CLIs currently have our hooks (read-only). */
export function hookStatus(opts: HookInstallOptions = {}): HookStatus[] {
	const home = opts.home ?? homedir();
	const env = opts.env ?? process.env;
	return selectTargets(opts).map((target) => {
		const files = target
			.files({ home, env, version: opts.versions?.[target.id] ?? null })
			.map((f) => {
				const path = resolvePath(f.path);
				return { path, installed: hasOurs(path, readText(path)) };
			});
		return {
			target: target.id,
			label: target.label,
			present: existsSync(target.configDir(home, env)),
			installed: files.some((f) => f.installed),
			files,
		};
	});
}

/** Human-readable rendering of a report (CLI output, app dialog). */
export function formatHookReport(report: HookInstallReport): string {
	const lines: string[] = [];
	for (const t of report.targets) {
		lines.push(
			`${t.label}: ${report.dryRun && t.status === "changed" ? "would change" : t.status}`,
		);
		for (const f of t.files) {
			if (f.changed) {
				lines.push(
					`  ${f.after === null ? "remove" : f.before === null ? "create" : "edit"} ${f.path}`,
				);
				if (report.dryRun) {
					lines.push(...f.diff.split("\n").map((l) => `    ${l}`));
				}
			}
		}
		for (const b of t.backups) lines.push(`  backup: ${b}`);
		for (const n of t.notes) lines.push(`  note: ${n}`);
	}
	return lines.join("\n");
}
