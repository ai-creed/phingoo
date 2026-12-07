import { join } from "node:path";
import type { MigrationFs } from "./migration-fs";

export type LockOwner = { pid: number; startTime: string };

export type LockDeps = {
	fs: MigrationFs;
	self: LockOwner;
	/** null = no such process; "unknown" = the probe itself failed. */
	processStartTime: (pid: number) => string | null | "unknown";
};

export type LockResult = "acquired" | "held-by-other" | "wedged";

const UNKNOWN_START_PREFIX = "unknown:";

/**
 * The start time a starter records for itself. A failed self-probe gets a
 * unique "unknown:" marker, which other starters never compare against a real
 * start time: such an owner counts as live until its pid is gone.
 */
export function ownerStartTime(
	probed: string | null | "unknown",
	nowMs: number,
): string {
	return probed === null || probed === "unknown"
		? `${UNKNOWN_START_PREFIX}${nowMs}`
		: probed;
}

export function lockPath(appData: string): string {
	return join(appData, "Phingoo.migration.lock");
}

export function lockWedgedMessage(path: string): string {
	return `Phingoo found a startup lock it cannot clear at ${path}. If no other Phingoo is open, delete that file and open Phingoo again.`;
}

function isEexist(error: unknown): boolean {
	return (error as NodeJS.ErrnoException | null)?.code === "EEXIST";
}

function isEnoent(error: unknown): boolean {
	return (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
}

function parseOwner(raw: string): LockOwner | null {
	try {
		const value = JSON.parse(raw) as Partial<LockOwner> | null;
		if (
			value !== null &&
			typeof value === "object" &&
			typeof value.pid === "number" &&
			typeof value.startTime === "string"
		) {
			return { pid: value.pid, startTime: value.startTime };
		}
	} catch {
		// fall through
	}
	return null;
}

function sameOwner(a: LockOwner, b: LockOwner): boolean {
	return a.pid === b.pid && a.startTime === b.startTime;
}

/** Read result: "missing" when the file is gone, null when unparseable. */
function readOwner(
	fs: MigrationFs,
	path: string,
): LockOwner | null | "missing" {
	try {
		return parseOwner(fs.readFile(path));
	} catch (error) {
		if (isEnoent(error)) return "missing";
		throw error;
	}
}

function isAlive(deps: LockDeps, owner: LockOwner): boolean {
	const start = deps.processStartTime(owner.pid);
	if (start === null) return false;
	if (start === "unknown") return true;
	if (owner.startTime.startsWith(UNKNOWN_START_PREFIX)) return true;
	return start === owner.startTime;
}

/**
 * No timeout: a lock is broken only when its owner is provably dead. Only a
 * break-lock holder unlinks another owner's lock, and it re-verifies the exact
 * dead owner while holding the break-lock.
 */
export function acquireMigrationLock(
	appData: string,
	deps: LockDeps,
): LockResult {
	const { fs, self } = deps;
	const lock = lockPath(appData);
	const breakLock = `${lock}.break`;
	const payload = JSON.stringify(self);

	let owner: LockOwner | null | "missing" = "missing";
	for (let attempt = 0; attempt < 2; attempt += 1) {
		try {
			fs.createExclusive(lock, payload);
		} catch (error) {
			if (!isEexist(error)) throw error;
			owner = readOwner(fs, lock);
			if (owner !== "missing") break;
			continue;
		}
		cleanStaleBreakLock(deps, breakLock);
		return "acquired";
	}
	if (owner === "missing") return "held-by-other";
	if (owner === null) return "wedged";
	if (isAlive(deps, owner)) return "held-by-other";

	try {
		fs.createExclusive(breakLock, payload);
	} catch (error) {
		if (!isEexist(error)) throw error;
		const breaker = readOwner(fs, breakLock);
		if (breaker === "missing") return "held-by-other";
		if (breaker !== null && isAlive(deps, breaker)) return "held-by-other";
		return "wedged";
	}

	try {
		const current = readOwner(fs, lock);
		if (
			current === "missing" ||
			current === null ||
			!sameOwner(current, owner)
		) {
			return "held-by-other";
		}
		fs.unlinkIfExists(lock);
		try {
			fs.createExclusive(lock, payload);
		} catch (error) {
			if (!isEexist(error)) throw error;
			return "held-by-other";
		}
		return "acquired";
	} finally {
		fs.unlinkIfExists(breakLock);
	}
}

/** Safe once we hold the main lock: a live breaker re-verifies against the dead owner. */
function cleanStaleBreakLock(deps: LockDeps, breakLock: string): void {
	const breaker = readOwner(deps.fs, breakLock);
	if (breaker === "missing") return;
	if (breaker === null || !isAlive(deps, breaker))
		deps.fs.unlinkIfExists(breakLock);
}

export function releaseMigrationLock(appData: string, deps: LockDeps): void {
	const lock = lockPath(appData);
	const owner = readOwner(deps.fs, lock);
	if (owner === "missing" || owner === null) return;
	if (sameOwner(owner, deps.self)) deps.fs.unlinkIfExists(lock);
}
