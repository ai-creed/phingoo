import { join } from "node:path";
import { deleteDisposable, isDisposable } from "./folder-classification";
import type { MigrationFs } from "./migration-fs";
import {
	acquireMigrationLock,
	type LockDeps,
	type LockOwner,
	lockPath,
	lockWedgedMessage,
	releaseMigrationLock,
} from "./migration-lock";
import {
	isMigrated,
	type MigrationMarker,
	writeMarker,
} from "./migration-marker";
import {
	applyStrayLegacyRule,
	collectPendingNotices,
} from "./set-aside-notices";

/** id = path relative to appData, or "stray:ai-14all". */
export type MigrationNotice = { id: string; message: string };

export type MigrationDeps = {
	fs: MigrationFs;
	self: LockOwner;
	now: () => Date;
	processStartTime: LockDeps["processStartTime"];
	/** Must be fail-closed: return true when detection itself fails. */
	isLegacyAppRunning: () => boolean;
	log: (event: string, data?: Record<string, unknown>) => void;
};

export type MigrationOutcome =
	| { kind: "proceed"; notices: MigrationNotice[] }
	| {
			kind: "quit";
			reason: "legacy-app-running" | "locked" | "failed";
			message: string | null;
	  };

export const MESSAGES = {
	legacyRunning: "Quit ai-14all, then open Phingoo again",
	lockWedged: lockWedgedMessage,
	failed: (dataFolder: string): string =>
		`Phingoo couldn't finish moving your data. It is safe in ${dataFolder}. Close any program using it and open Phingoo again.`,
} as const;

const OUTER_SET_ASIDE_PREFIX = "Phingoo-before-migration-";
const INNER_SET_ASIDE_PREFIX = "phingoo-before-migration-";
const PAIRING_FILES = ["identity.enc", "paired-device.enc", "push-token.enc"];
type From = NonNullable<MigrationMarker["from"]>;

/**
 * Staging folders. Provenance is carried by the staging folder's name, so step A
 * stays one atomic rename, nothing is written into the user's tree, and a
 * resumed run (rule 1) records the same `from` as an uninterrupted one.
 */
type Paths = {
	old: string;
	new: string;
	/** Rule 3: `old` staged. */
	staging: string;
	/** Rule 4: `new` (holding an inner `ai-14all/`) staged. */
	stagingInner: string;
};

function pathsFor(appData: string): Paths {
	return {
		old: join(appData, "ai-14all"),
		new: join(appData, "Phingoo"),
		staging: join(appData, "Phingoo.migrating"),
		stagingInner: join(appData, "Phingoo.migrating-inner"),
	};
}

function pad(n: number): string {
	return String(n).padStart(2, "0");
}

function timestamp(now: Date): string {
	return (
		`${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}` +
		`-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`
	);
}

/** Free path `parent/prefix<yyyyMMdd-HHmmss>[-N]`; a dangling symlink counts as taken. */
export function setAsideName(
	fs: MigrationFs,
	parent: string,
	prefix: string,
	now: Date,
): string {
	const base = join(parent, `${prefix}${timestamp(now)}`);
	const taken = (p: string): boolean => fs.exists(p) || fs.isSymlink(p);
	if (!taken(base)) return base;
	for (let n = 2; ; n += 1) {
		const candidate = `${base}-${n}`;
		if (!taken(candidate)) return candidate;
	}
}

export function runLegacyMigration(
	appData: string,
	deps: MigrationDeps,
): MigrationOutcome {
	const { fs, log } = deps;
	const paths = pathsFor(appData);
	const lockDeps: LockDeps = {
		fs,
		self: deps.self,
		processStartTime: deps.processStartTime,
	};

	let lock: ReturnType<typeof acquireMigrationLock>;
	try {
		lock = acquireMigrationLock(appData, lockDeps);
	} catch (error) {
		log("migration.lock-error", { error: errorText(error) });
		safeRelease(appData, lockDeps, log);
		return failed(fs, paths);
	}
	log("migration.lock", { result: lock });
	if (lock === "held-by-other") {
		return { kind: "quit", reason: "locked", message: null };
	}
	if (lock === "wedged") {
		return {
			kind: "quit",
			reason: "locked",
			message: MESSAGES.lockWedged(lockPath(appData)),
		};
	}

	try {
		return decide(appData, paths, deps);
	} catch (error) {
		// Fail closed: nothing is deleted or moved on this path.
		log("migration.failed", { error: errorText(error) });
		return failed(fs, paths);
	} finally {
		safeRelease(appData, lockDeps, log);
	}
}

function decide(
	appData: string,
	paths: Paths,
	deps: MigrationDeps,
): MigrationOutcome {
	const { fs, log } = deps;

	const stagedOld = fs.exists(paths.staging);
	const stagedInner = fs.exists(paths.stagingInner);
	if (stagedOld && stagedInner) {
		// Never merge or guess: only one migrator stages, so this is not ours.
		throw new Error("both staging folders exist");
	}
	if (stagedOld || stagedInner) {
		const from: From = stagedInner ? "phingoo-inner" : "ai-14all";
		const staging = stagedInner ? paths.stagingInner : paths.staging;
		log("migration.rule1-resume", { staging, from });
		finishFromStaging(appData, paths, deps, staging, from);
		return proceed(appData, deps);
	}

	if (isMigrated(fs, paths.new)) {
		log("migration.rule2-migrated");
		return proceed(appData, deps);
	}

	if (!isDisposable(fs, paths.old)) {
		if (deps.isLegacyAppRunning()) {
			log("migration.rule3-legacy-running");
			return {
				kind: "quit",
				reason: "legacy-app-running",
				message: MESSAGES.legacyRunning,
			};
		}
		log("migration.rule3-migrate-old");
		// A non-directory `old` cannot be staged; stop before touching anything.
		if (!fs.isDirectory(paths.old)) throw new Error("old is not a directory");
		clearNew(appData, paths, deps);
		log("migration.stepA", { from: paths.old });
		fs.rename(paths.old, paths.staging);
		finishFromStaging(appData, paths, deps, paths.staging, "ai-14all");
		return proceed(appData, deps);
	}

	if (fs.exists(join(paths.new, "ai-14all"))) {
		log("migration.rule4-inner-only");
		log("migration.stepA", { from: paths.new });
		fs.rename(paths.new, paths.stagingInner);
		finishFromStaging(
			appData,
			paths,
			deps,
			paths.stagingInner,
			"phingoo-inner",
		);
		return proceed(appData, deps);
	}

	log("migration.rule5-fresh", { oldExists: fs.exists(paths.old) });
	if (fs.exists(paths.old)) deleteDisposableOldBestEffort(paths.old, deps);
	if (isDanglingLink(fs, paths.new)) setAsideNew(appData, paths, deps);
	const inner = join(paths.new, "phingoo");
	fs.mkdirp(inner);
	writeMarker(fs, inner, marker(null, deps.now()));
	return proceed(appData, deps);
}

/**
 * Rule 5 cleanup is best effort (fail-closed covers steps A–D only): a running
 * ai-14all may recreate the folder, and a failed delete must not block launch.
 * User data appearing in `old` mid-delete is the exception: fail closed.
 */
function deleteDisposableOldBestEffort(old: string, deps: MigrationDeps): void {
	if (deps.isLegacyAppRunning()) {
		deps.log("migration.rule5-keep-old-legacy-running");
		return;
	}
	try {
		deleteDisposable(deps.fs, old);
	} catch (error) {
		if (error instanceof Error && error.message === "not disposable") {
			throw error;
		}
		deps.log("migration.rule5-delete-old-failed", {
			error: error instanceof Error ? error.message : String(error),
		});
	}
}

/** Steps B, C, D. Each is idempotent so a resumed run repeats them safely. */
function finishFromStaging(
	appData: string,
	paths: Paths,
	deps: MigrationDeps,
	staging: string,
	from: From,
): void {
	const { fs, log } = deps;
	const legacyInner = join(staging, "ai-14all");
	const inner = join(staging, "phingoo");

	// B
	if (fs.exists(legacyInner)) {
		if (fs.exists(inner)) {
			const aside = setAsideName(
				fs,
				staging,
				INNER_SET_ASIDE_PREFIX,
				deps.now(),
			);
			log("migration.stepB-set-aside", { to: aside });
			fs.rename(inner, aside);
		}
		log("migration.stepB");
		fs.rename(legacyInner, inner);
	}

	// C
	log("migration.stepC");
	for (const name of PAIRING_FILES) {
		fs.unlinkIfExists(join(inner, "xbp", name));
	}

	// D
	clearNew(appData, paths, deps);
	fs.mkdirp(inner);
	writeMarker(fs, inner, marker(from, deps.now()));
	log("migration.stepD-publish", { from });
	fs.rename(staging, paths.new);
}

/**
 * Deletes a disposable `new`, or sets a populated one aside; never merges. A
 * dangling symlink counts as user data: only the link is moved aside.
 */
function clearNew(appData: string, paths: Paths, deps: MigrationDeps): void {
	const { fs, log } = deps;
	if (isDanglingLink(fs, paths.new)) {
		setAsideNew(appData, paths, deps);
		return;
	}
	if (!fs.exists(paths.new)) return;
	if (isDisposable(fs, paths.new)) {
		log("migration.delete-disposable-new");
		deleteDisposable(fs, paths.new);
		return;
	}
	setAsideNew(appData, paths, deps);
}

function setAsideNew(appData: string, paths: Paths, deps: MigrationDeps): void {
	const aside = setAsideName(
		deps.fs,
		appData,
		OUTER_SET_ASIDE_PREFIX,
		deps.now(),
	);
	deps.log("migration.set-aside-new", { to: aside });
	deps.fs.rename(paths.new, aside);
}

/** `exists` follows links, so a dangling link reads as missing yet blocks rename/mkdir. */
function isDanglingLink(fs: MigrationFs, p: string): boolean {
	return fs.isSymlink(p) && !fs.exists(p);
}

function marker(from: MigrationMarker["from"], now: Date): MigrationMarker {
	return { from, completedAt: now.toISOString(), noticesShown: [] };
}

/** Step E and the stray rule; their errors never change the outcome. */
function proceed(appData: string, deps: MigrationDeps): MigrationOutcome {
	const notices: MigrationNotice[] = [];
	try {
		notices.push(...collectPendingNotices(appData, deps.fs, deps.log));
		notices.push(...applyStrayLegacyRule(appData, deps));
	} catch (error) {
		deps.log("migration.notices-error", { error: errorText(error) });
	}
	return { kind: "proceed", notices };
}

function failed(fs: MigrationFs, paths: Paths): MigrationOutcome {
	return {
		kind: "quit",
		reason: "failed",
		message: MESSAGES.failed(dataFolder(fs, paths)),
	};
}

/** The folder that now holds the data: staging after A, old before it. */
function dataFolder(fs: MigrationFs, paths: Paths): string {
	try {
		if (fs.exists(paths.staging)) return paths.staging;
		if (fs.exists(paths.stagingInner)) return paths.stagingInner;
		if (fs.exists(paths.old)) return paths.old;
		return paths.new;
	} catch {
		return paths.old;
	}
}

function safeRelease(
	appData: string,
	lockDeps: LockDeps,
	log: MigrationDeps["log"],
): void {
	try {
		releaseMigrationLock(appData, lockDeps);
	} catch (error) {
		log("migration.lock-release-error", { error: errorText(error) });
	}
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
