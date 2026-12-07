import {
	mkdtempSync,
	readFileSync,
	utimesSync,
	writeFileSync,
	existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	acquireMigrationLock,
	ownerStartTime,
	releaseMigrationLock,
	type LockDeps,
	type LockOwner,
} from "../../../../../services/platform/legacy-migration/migration-lock";
import {
	nodeMigrationFs,
	type MigrationFs,
} from "../../../../../services/platform/legacy-migration/migration-fs";

const SELF: LockOwner = { pid: 100, startTime: "t-self" };
const OTHER: LockOwner = { pid: 200, startTime: "t-other" };

function makeAppData(): string {
	return mkdtempSync(join(tmpdir(), "lock-"));
}

const lockOf = (a: string): string => join(a, "Phingoo.migration.lock");
const breakOf = (a: string): string => join(a, "Phingoo.migration.lock.break");

function put(path: string, owner: LockOwner): void {
	writeFileSync(path, JSON.stringify(owner));
}

function read(path: string): LockOwner {
	return JSON.parse(readFileSync(path, "utf8")) as LockOwner;
}

function deps(
	probe: LockDeps["processStartTime"],
	self: LockOwner = SELF,
	fs: MigrationFs = nodeMigrationFs,
): LockDeps {
	return { fs, self, processStartTime: probe };
}

const dead = (): null => null;
const aliveAsOther = (pid: number): string | null =>
	pid === OTHER.pid ? OTHER.startTime : null;

describe("acquireMigrationLock", () => {
	it("acquires a fresh lock", () => {
		const a = makeAppData();
		expect(acquireMigrationLock(a, deps(dead))).toBe("acquired");
		expect(read(lockOf(a))).toEqual(SELF);
	});

	it("reports held-by-other for a live owner and leaves the file unchanged", () => {
		const a = makeAppData();
		put(lockOf(a), OTHER);
		expect(acquireMigrationLock(a, deps(aliveAsOther))).toBe("held-by-other");
		expect(read(lockOf(a))).toEqual(OTHER);
	});

	it("never times out a live owner, even with a 24h-old lock", () => {
		const a = makeAppData();
		put(lockOf(a), OTHER);
		const old = new Date(Date.now() - 24 * 3600 * 1000);
		utimesSync(lockOf(a), old, old);
		expect(acquireMigrationLock(a, deps(aliveAsOther))).toBe("held-by-other");
		expect(read(lockOf(a))).toEqual(OTHER);
	});

	it("breaks a lock whose owner process is gone", () => {
		const a = makeAppData();
		put(lockOf(a), OTHER);
		expect(acquireMigrationLock(a, deps(dead))).toBe("acquired");
		expect(read(lockOf(a))).toEqual(SELF);
		expect(existsSync(breakOf(a))).toBe(false);
	});

	it("breaks a lock whose pid was reused with a different start time", () => {
		const a = makeAppData();
		put(lockOf(a), OTHER);
		expect(
			acquireMigrationLock(
				a,
				deps(() => "t-reused"),
			),
		).toBe("acquired");
		expect(read(lockOf(a))).toEqual(SELF);
	});

	it("treats a failed probe as alive", () => {
		const a = makeAppData();
		put(lockOf(a), OTHER);
		expect(
			acquireMigrationLock(
				a,
				deps(() => "unknown"),
			),
		).toBe("held-by-other");
		expect(read(lockOf(a))).toEqual(OTHER);
	});

	it("keeps a live owner whose own start-time probe failed, even when a later probe succeeds", () => {
		const a = makeAppData();
		const unprobed: LockOwner = {
			pid: OTHER.pid,
			startTime: ownerStartTime("unknown", 1234),
		};
		put(lockOf(a), unprobed);
		expect(
			acquireMigrationLock(
				a,
				deps(() => "t-real-start"),
			),
		).toBe("held-by-other");
		expect(read(lockOf(a))).toEqual(unprobed);
		expect(existsSync(breakOf(a))).toBe(false);
	});

	it("breaks an unprobed owner's lock once its pid is gone", () => {
		const a = makeAppData();
		put(lockOf(a), { pid: OTHER.pid, startTime: ownerStartTime(null, 1234) });
		expect(acquireMigrationLock(a, deps(dead))).toBe("acquired");
		expect(read(lockOf(a))).toEqual(SELF);
	});

	it("reports wedged for an unparseable lock and never breaks it", () => {
		const a = makeAppData();
		writeFileSync(lockOf(a), "{");
		expect(acquireMigrationLock(a, deps(dead))).toBe("wedged");
		expect(readFileSync(lockOf(a), "utf8")).toBe("{");
	});

	it("reports wedged when the lock lacks a numeric pid or string startTime", () => {
		const a = makeAppData();
		writeFileSync(lockOf(a), JSON.stringify({ pid: "1", startTime: 5 }));
		expect(acquireMigrationLock(a, deps(dead))).toBe("wedged");
	});

	it("reports wedged when a dead breaker left the break-lock", () => {
		const a = makeAppData();
		put(lockOf(a), OTHER);
		put(breakOf(a), OTHER);
		expect(acquireMigrationLock(a, deps(dead))).toBe("wedged");
		expect(read(lockOf(a))).toEqual(OTHER);
		expect(read(breakOf(a))).toEqual(OTHER);
	});

	it("reports held-by-other when the break-lock owner is alive", () => {
		const a = makeAppData();
		put(lockOf(a), { pid: 300, startTime: "gone" });
		put(breakOf(a), OTHER);
		expect(
			acquireMigrationLock(
				a,
				deps((pid) => (pid === OTHER.pid ? OTHER.startTime : null)),
			),
		).toBe("held-by-other");
		expect(read(breakOf(a))).toEqual(OTHER);
	});

	it("returns held-by-other when re-verify sees a different owner, without unlinking", () => {
		const a = makeAppData();
		const first: LockOwner = { pid: 300, startTime: "t-first" };
		put(lockOf(a), first);
		const swapping: MigrationFs = {
			...nodeMigrationFs,
			createExclusive(p, data) {
				nodeMigrationFs.createExclusive(p, data);
				if (p === breakOf(a)) put(lockOf(a), OTHER);
			},
		};
		const probe = (pid: number): string | null =>
			pid === OTHER.pid ? OTHER.startTime : null;
		expect(acquireMigrationLock(a, deps(probe, SELF, swapping))).toBe(
			"held-by-other",
		);
		expect(read(lockOf(a))).toEqual(OTHER);
		expect(existsSync(breakOf(a))).toBe(false);
	});

	it("retries once when the lock vanishes between EEXIST and read", () => {
		const a = makeAppData();
		put(lockOf(a), OTHER);
		let vanished = false;
		const flaky: MigrationFs = {
			...nodeMigrationFs,
			readFile(p) {
				if (p === lockOf(a) && !vanished) {
					vanished = true;
					nodeMigrationFs.unlinkIfExists(p);
				}
				return nodeMigrationFs.readFile(p);
			},
		};
		expect(acquireMigrationLock(a, deps(dead, SELF, flaky))).toBe("acquired");
		expect(read(lockOf(a))).toEqual(SELF);
	});

	it("removes the break-lock when a step after taking it throws", () => {
		const a = makeAppData();
		put(lockOf(a), OTHER);
		let lockCreates = 0;
		const failing: MigrationFs = {
			...nodeMigrationFs,
			createExclusive(p, data) {
				if (p === lockOf(a) && (lockCreates += 1) === 2) {
					throw Object.assign(new Error("io"), { code: "EIO" });
				}
				nodeMigrationFs.createExclusive(p, data);
			},
		};
		// first createExclusive(lock) hits EEXIST (count 1); the re-create is count 2
		expect(() => acquireMigrationLock(a, deps(dead, SELF, failing))).toThrow(
			"io",
		);
		expect(existsSync(breakOf(a))).toBe(false);
	});

	it("cleans a dead-owner break-lock after acquiring a free lock", () => {
		const a = makeAppData();
		put(breakOf(a), OTHER);
		expect(acquireMigrationLock(a, deps(dead))).toBe("acquired");
		expect(existsSync(breakOf(a))).toBe(false);
	});

	it("leaves a live-owner break-lock after acquiring a free lock", () => {
		const a = makeAppData();
		put(breakOf(a), OTHER);
		expect(acquireMigrationLock(a, deps(aliveAsOther))).toBe("acquired");
		expect(read(breakOf(a))).toEqual(OTHER);
	});

	it("lets exactly one of two competing starters win a dead lock", () => {
		const a = makeAppData();
		put(lockOf(a), { pid: 300, startTime: "t-dead" });
		const selfB: LockOwner = { pid: 101, startTime: "t-b" };
		const results: Record<string, string> = {};
		const aliveA = (pid: number): string | null =>
			pid === SELF.pid ? SELF.startTime : null;
		const depsB = deps(aliveA, selfB);
		const interleaved: MigrationFs = {
			...nodeMigrationFs,
			createExclusive(p, data) {
				nodeMigrationFs.createExclusive(p, data);
				if (p === breakOf(a) && !results.B) {
					results.B = acquireMigrationLock(a, depsB);
				}
			},
		};
		results.A = acquireMigrationLock(a, deps(dead, SELF, interleaved));
		const winners = Object.entries(results).filter(([, r]) => r === "acquired");
		expect(winners).toHaveLength(1);
		expect(winners[0]?.[0]).toBe("A");
		expect(results.B).toBe("held-by-other");
		expect(read(lockOf(a))).toEqual(SELF);
		expect(existsSync(breakOf(a))).toBe(false);
	});
});

describe("ownerStartTime", () => {
	it("keeps a probed start time", () => {
		expect(ownerStartTime("Sun Dec  6 10:00:00 2026", 1)).toBe(
			"Sun Dec  6 10:00:00 2026",
		);
	});

	it("marks a failed or empty self-probe as unknown", () => {
		expect(ownerStartTime("unknown", 42)).toBe("unknown:42");
		expect(ownerStartTime(null, 42)).toBe("unknown:42");
	});
});

describe("releaseMigrationLock", () => {
	it("unlinks the lock when self owns it", () => {
		const a = makeAppData();
		put(lockOf(a), SELF);
		releaseMigrationLock(a, deps(dead));
		expect(existsSync(lockOf(a))).toBe(false);
	});

	it("leaves a lock owned by someone else", () => {
		const a = makeAppData();
		put(lockOf(a), OTHER);
		releaseMigrationLock(a, deps(dead));
		expect(read(lockOf(a))).toEqual(OTHER);
	});

	it("does nothing for a missing or unparseable lock", () => {
		const a = makeAppData();
		releaseMigrationLock(a, deps(dead));
		writeFileSync(lockOf(a), "{");
		releaseMigrationLock(a, deps(dead));
		expect(readFileSync(lockOf(a), "utf8")).toBe("{");
	});
});
