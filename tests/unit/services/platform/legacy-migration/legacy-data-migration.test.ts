import {
	chmodSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	readlinkSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	MESSAGES,
	runLegacyMigration,
	setAsideName,
} from "../../../../../services/platform/legacy-migration/legacy-data-migration";
import {
	type MigrationFs,
	nodeMigrationFs,
} from "../../../../../services/platform/legacy-migration/migration-fs";
import { lockPath } from "../../../../../services/platform/legacy-migration/migration-lock";
import {
	deps,
	makeAppData,
	NOW,
	put,
	seedUserData,
	TS,
} from "./helpers/fixtures";
import { snapshotTree } from "./helpers/tree";

const COMPLETED_AT = NOW.toISOString();
/** A real EACCES needs POSIX modes and a non-root user. */
const canDenyAccess = process.platform !== "win32" && process.getuid?.() !== 0;
const DEV_SETTINGS = JSON.stringify({ s: "dev" });
const DEV_STATE = JSON.stringify({ ws: "dev" });

function marker(from: "ai-14all" | "phingoo-inner" | null): string {
	return JSON.stringify({ from, completedAt: COMPLETED_AT, noticesShown: [] });
}

/** Expected published tree for seedUserData(tag) under `Phingoo/`. */
function publishedTree(
	tag: string,
	from: "ai-14all" | "phingoo-inner",
): Record<string, string> {
	return {
		Phingoo: "<dir>",
		"Phingoo/phingoo": "<dir>",
		"Phingoo/phingoo/legacy-migration.json": marker(from),
		"Phingoo/phingoo/mcp-port": "4242",
		"Phingoo/phingoo/xbp": "<dir>",
		"Phingoo/phingoo/xbp/audit.jsonl": `audit-${tag}`,
		"Phingoo/settings.json": `{"s":"${tag}"}`,
		"Phingoo/workspace-state.json": `{"ws":"${tag}"}`,
	};
}

/** Prefixes every key of `tree` with `prefix/`. */
function under(
	prefix: string,
	tree: Record<string, string>,
): Record<string, string> {
	const out: Record<string, string> = { [prefix]: "<dir>" };
	for (const [k, v] of Object.entries(tree)) out[`${prefix}/${k}`] = v;
	return out;
}

const PROCEED = { kind: "proceed", notices: [] };

/** Expected proceed outcome carrying set-aside notices for the given ids. */
function proceedWith(
	appData: string,
	...ids: string[]
): { kind: "proceed"; notices: { id: string; message: string }[] } {
	return {
		kind: "proceed",
		notices: ids.map((id) => ({
			id,
			message: `Phingoo loaded your ai-14all data. The Phingoo data that was here before is kept in ${join(appData, id)}.`,
		})),
	};
}

describe("runLegacyMigration", () => {
	it("fresh install writes a from:null marker", () => {
		const a = makeAppData();
		expect(runLegacyMigration(a, deps())).toEqual(PROCEED);
		expect(snapshotTree(a)).toEqual({
			Phingoo: "<dir>",
			"Phingoo/phingoo": "<dir>",
			"Phingoo/phingoo/legacy-migration.json": marker(null),
		});
	});

	it("moves a populated old folder, drops pairing files, keeps audit", () => {
		const a = makeAppData();
		seedUserData(join(a, "ai-14all"), "old");
		expect(runLegacyMigration(a, deps())).toEqual(PROCEED);
		expect(snapshotTree(a)).toEqual(publishedTree("old", "ai-14all"));
	});

	it("deletes a disposable new folder before migrating", () => {
		const a = makeAppData();
		seedUserData(join(a, "ai-14all"), "old");
		put(join(a, "Phingoo", "Cache", "data_0"), "cache");
		put(join(a, "Phingoo", "Preferences"), "{}");
		expect(runLegacyMigration(a, deps())).toEqual(PROCEED);
		expect(snapshotTree(a)).toEqual(publishedTree("old", "ai-14all"));
	});

	it("treats unmarked data (insights, usage ledger) in old as user data", () => {
		const a = makeAppData();
		put(join(a, "ai-14all", "insights", "insights.db"), "db");
		put(join(a, "ai-14all", "usage-ledger.jsonl"), "ledger");
		expect(runLegacyMigration(a, deps())).toEqual(PROCEED);
		expect(snapshotTree(a)).toEqual({
			Phingoo: "<dir>",
			"Phingoo/insights": "<dir>",
			"Phingoo/insights/insights.db": "db",
			"Phingoo/phingoo": "<dir>",
			"Phingoo/phingoo/legacy-migration.json": marker("ai-14all"),
			"Phingoo/usage-ledger.jsonl": "ledger",
		});
	});

	it("sets aside a new folder that holds only unmarked data", () => {
		const a = makeAppData();
		seedUserData(join(a, "ai-14all"), "old");
		put(join(a, "Phingoo", "insights", "insights.db"), "db");
		put(join(a, "Phingoo", "usage-ledger.jsonl"), "ledger");
		expect(runLegacyMigration(a, deps())).toEqual(
			proceedWith(a, `Phingoo-before-migration-${TS}`),
		);
		expect(snapshotTree(a)).toEqual({
			...publishedTree("old", "ai-14all"),
			[`Phingoo-before-migration-${TS}`]: "<dir>",
			[`Phingoo-before-migration-${TS}/insights`]: "<dir>",
			[`Phingoo-before-migration-${TS}/insights/insights.db`]: "db",
			[`Phingoo-before-migration-${TS}/usage-ledger.jsonl`]: "ledger",
		});
	});

	it("dev-then-packaged: sets aside dev data intact and publishes old data", () => {
		const a = makeAppData();
		seedUserData(join(a, "ai-14all"), "old");
		put(join(a, "Phingoo", "settings.json"), DEV_SETTINGS);
		put(join(a, "Phingoo", "workspace-state.json"), DEV_STATE);
		expect(runLegacyMigration(a, deps())).toEqual(
			proceedWith(a, `Phingoo-before-migration-${TS}`),
		);
		expect(snapshotTree(a)).toEqual({
			...publishedTree("old", "ai-14all"),
			[`Phingoo-before-migration-${TS}`]: "<dir>",
			[`Phingoo-before-migration-${TS}/settings.json`]: DEV_SETTINGS,
			[`Phingoo-before-migration-${TS}/workspace-state.json`]: DEV_STATE,
		});
	});

	it("inner-only: migrates new/ai-14all to new/phingoo", () => {
		const a = makeAppData();
		seedUserData(join(a, "Phingoo"), "inner");
		expect(runLegacyMigration(a, deps())).toEqual(PROCEED);
		expect(snapshotTree(a)).toEqual(publishedTree("inner", "phingoo-inner"));
	});

	it("inner both: keeps an existing inner phingoo/ as a set-aside sibling", () => {
		const a = makeAppData();
		seedUserData(join(a, "ai-14all"), "old");
		put(join(a, "ai-14all", "phingoo", "mcp-port", "x"), "prior");
		put(join(a, "ai-14all", "phingoo", "xbp", "identity.enc"), "prior-id");
		expect(runLegacyMigration(a, deps())).toEqual(
			proceedWith(a, `Phingoo/phingoo-before-migration-${TS}`),
		);
		const inner = `Phingoo/phingoo-before-migration-${TS}`;
		expect(snapshotTree(a)).toEqual({
			...publishedTree("old", "ai-14all"),
			[inner]: "<dir>",
			[`${inner}/mcp-port`]: "<dir>",
			[`${inner}/mcp-port/x`]: "prior",
			[`${inner}/xbp`]: "<dir>",
			[`${inner}/xbp/identity.enc`]: "prior-id",
		});
	});

	it("suffixes the set-aside name when the timestamped name is taken", () => {
		const a = makeAppData();
		seedUserData(join(a, "ai-14all"), "old");
		put(join(a, `Phingoo-before-migration-${TS}`, "earlier"), "earlier");
		put(join(a, "Phingoo", "settings.json"), DEV_SETTINGS);
		expect(runLegacyMigration(a, deps())).toEqual(
			proceedWith(
				a,
				`Phingoo-before-migration-${TS}`,
				`Phingoo-before-migration-${TS}-2`,
			),
		);
		expect(snapshotTree(a)).toEqual({
			...publishedTree("old", "ai-14all"),
			[`Phingoo-before-migration-${TS}`]: "<dir>",
			[`Phingoo-before-migration-${TS}/earlier`]: "earlier",
			[`Phingoo-before-migration-${TS}-2`]: "<dir>",
			[`Phingoo-before-migration-${TS}-2/settings.json`]: DEV_SETTINGS,
		});
	});

	it("quits untouched while ai-14all is running", () => {
		const a = makeAppData();
		seedUserData(join(a, "ai-14all"), "old");
		put(join(a, "Phingoo", "settings.json"), DEV_SETTINGS);
		const before = snapshotTree(a);
		expect(
			runLegacyMigration(a, deps({ isLegacyAppRunning: () => true })),
		).toEqual({
			kind: "quit",
			reason: "legacy-app-running",
			message: "Quit ai-14all, then open Phingoo again",
		});
		expect(snapshotTree(a)).toEqual(before);
	});

	it("fails closed naming old when rename(old, staging) throws", () => {
		const a = makeAppData();
		seedUserData(join(a, "ai-14all"), "old");
		const before = snapshotTree(a);
		const fs: MigrationFs = {
			...nodeMigrationFs,
			rename(from, to) {
				if (from === join(a, "ai-14all")) {
					throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
				}
				nodeMigrationFs.rename(from, to);
			},
		};
		const old = join(a, "ai-14all");
		expect(runLegacyMigration(a, deps({ fs }))).toEqual({
			kind: "quit",
			reason: "failed",
			message: `Phingoo couldn't finish moving your data. It is safe in ${old}. Close any program using it and open Phingoo again.`,
		});
		expect(MESSAGES.failed(old)).toContain(old);
		expect(snapshotTree(a)).toEqual(before);
	});

	it("fails closed naming staging when a step after A throws", () => {
		const a = makeAppData();
		seedUserData(join(a, "ai-14all"), "old");
		const staging = join(a, "Phingoo.migrating");
		const fs: MigrationFs = {
			...nodeMigrationFs,
			writeFileAtomic() {
				throw new Error("EIO");
			},
		};
		expect(runLegacyMigration(a, deps({ fs }))).toEqual({
			kind: "quit",
			reason: "failed",
			message: MESSAGES.failed(staging),
		});
		const tree = snapshotTree(a);
		expect(tree["Phingoo.migrating/workspace-state.json"]).toBe('{"ws":"old"}');
		expect(tree["Phingoo.migrating/phingoo/xbp/audit.jsonl"]).toBe("audit-old");
		expect(tree[lockPath(a).slice(a.length + 1)]).toBeUndefined();
	});

	it("fails closed before step A when old is a file, not a folder", () => {
		const a = makeAppData();
		put(join(a, "ai-14all"), "not a folder");
		const before = snapshotTree(a);
		expect(runLegacyMigration(a, deps())).toEqual({
			kind: "quit",
			reason: "failed",
			message: MESSAGES.failed(join(a, "ai-14all")),
		});
		expect(snapshotTree(a)).toEqual(before);
	});

	it("fails closed when acquiring the lock throws", () => {
		const a = makeAppData();
		seedUserData(join(a, "ai-14all"), "old");
		const before = snapshotTree(a);
		const fs: MigrationFs = {
			...nodeMigrationFs,
			createExclusive() {
				throw Object.assign(new Error("EACCES"), { code: "EACCES" });
			},
		};
		expect(runLegacyMigration(a, deps({ fs }))).toEqual({
			kind: "quit",
			reason: "failed",
			message: MESSAGES.failed(join(a, "ai-14all")),
		});
		expect(snapshotTree(a)).toEqual(before);
	});

	it("quits silently when a live owner holds the lock", () => {
		const a = makeAppData();
		seedUserData(join(a, "ai-14all"), "old");
		put(lockPath(a), JSON.stringify({ pid: 2, startTime: "T2" }));
		const before = snapshotTree(a);
		expect(
			runLegacyMigration(
				a,
				deps({ processStartTime: (pid) => (pid === 2 ? "T2" : null) }),
			),
		).toEqual({ kind: "quit", reason: "locked", message: null });
		expect(snapshotTree(a)).toEqual(before);
	});

	it("breaks a dead owner's lock and migrates", () => {
		const a = makeAppData();
		seedUserData(join(a, "ai-14all"), "old");
		put(lockPath(a), JSON.stringify({ pid: 2, startTime: "T2" }));
		expect(runLegacyMigration(a, deps())).toEqual(PROCEED);
		expect(snapshotTree(a)).toEqual(publishedTree("old", "ai-14all"));
	});

	it("quits with the wedged message on an unparseable lock", () => {
		const a = makeAppData();
		seedUserData(join(a, "ai-14all"), "old");
		put(lockPath(a), "not json");
		const before = snapshotTree(a);
		expect(runLegacyMigration(a, deps())).toEqual({
			kind: "quit",
			reason: "locked",
			message: MESSAGES.lockWedged(lockPath(a)),
		});
		expect(MESSAGES.lockWedged(lockPath(a))).toContain(lockPath(a));
		expect(snapshotTree(a)).toEqual(before);
	});

	it("leaves an already migrated folder and its pairing files alone", () => {
		const a = makeAppData();
		put(join(a, "Phingoo", "phingoo", "legacy-migration.json"), marker(null));
		put(join(a, "Phingoo", "phingoo", "xbp", "identity.enc"), "new-id");
		put(join(a, "Phingoo", "phingoo", "xbp", "paired-device.enc"), "new-pd");
		put(join(a, "Phingoo", "phingoo", "xbp", "push-token.enc"), "new-pt");
		const before = snapshotTree(a);
		expect(runLegacyMigration(a, deps())).toEqual(PROCEED);
		expect(snapshotTree(a)).toEqual(before);
	});

	it("deletes a disposable-only old folder and writes a fresh marker", () => {
		const a = makeAppData();
		put(join(a, "ai-14all", ".DS_Store"), "x");
		expect(runLegacyMigration(a, deps())).toEqual(PROCEED);
		expect(snapshotTree(a)).toEqual({
			Phingoo: "<dir>",
			"Phingoo/phingoo": "<dir>",
			"Phingoo/phingoo/legacy-migration.json": marker(null),
		});
	});

	it("keeps a disposable old folder while ai-14all runs and still proceeds (rule 5)", () => {
		const a = makeAppData();
		put(join(a, "ai-14all", ".DS_Store"), "x");
		expect(
			runLegacyMigration(a, deps({ isLegacyAppRunning: () => true })),
		).toEqual(PROCEED);
		expect(snapshotTree(a)).toEqual({
			"ai-14all": "<dir>",
			"ai-14all/.DS_Store": "x",
			Phingoo: "<dir>",
			"Phingoo/phingoo": "<dir>",
			"Phingoo/phingoo/legacy-migration.json": marker(null),
		});
	});

	it("proceeds when deleting a disposable old folder fails (rule 5)", () => {
		const a = makeAppData();
		put(join(a, "ai-14all", ".DS_Store"), "x");
		const oldDir = join(a, "ai-14all");
		const fs: MigrationFs = {
			...nodeMigrationFs,
			unlinkIfExists: (path) => {
				if (path.startsWith(oldDir)) throw new Error("EBUSY");
				nodeMigrationFs.unlinkIfExists(path);
			},
		};
		const events: string[] = [];
		expect(
			runLegacyMigration(a, deps({ fs, log: (e) => events.push(e) })),
		).toEqual(PROCEED);
		expect(snapshotTree(a)).toEqual({
			"ai-14all": "<dir>",
			"ai-14all/.DS_Store": "x",
			Phingoo: "<dir>",
			"Phingoo/phingoo": "<dir>",
			"Phingoo/phingoo/legacy-migration.json": marker(null),
		});
		expect(events).toContain("migration.rule5-delete-old-failed");
	});

	it("fails closed when user data appears in old before the rule-5 delete", () => {
		const a = makeAppData();
		const oldDir = join(a, "ai-14all");
		put(join(oldDir, ".DS_Store"), "x");
		// ai-14all starts and writes data between the disposable check and the delete.
		const isLegacyAppRunning = () => {
			put(join(oldDir, "settings.json"), DEV_SETTINGS);
			return false;
		};
		expect(runLegacyMigration(a, deps({ isLegacyAppRunning }))).toEqual({
			kind: "quit",
			reason: "failed",
			message: MESSAGES.failed(oldDir),
		});
		const tree = snapshotTree(a);
		expect(tree["ai-14all/settings.json"]).toBe(DEV_SETTINGS);
		expect(tree["ai-14all/.DS_Store"]).toBe("x");
		expect(tree["Phingoo/phingoo/legacy-migration.json"]).toBeUndefined();
	});

	it("resumes from staging and sets aside a populated new folder (rule 1)", () => {
		const a = makeAppData();
		seedUserData(join(a, "Phingoo.migrating"), "old");
		put(join(a, "Phingoo", "settings.json"), DEV_SETTINGS);
		expect(runLegacyMigration(a, deps())).toEqual(
			proceedWith(a, `Phingoo-before-migration-${TS}`),
		);
		expect(snapshotTree(a)).toEqual({
			...publishedTree("old", "ai-14all"),
			...under(`Phingoo-before-migration-${TS}`, {
				"settings.json": DEV_SETTINGS,
			}),
		});
	});

	it("resumes after step D wrote the marker and keeps its provenance", () => {
		const a = makeAppData();
		seedUserData(join(a, "Phingoo.migrating-inner"), "inner");
		const staging = join(a, "Phingoo.migrating-inner");
		nodeMigrationFs.rename(join(staging, "ai-14all"), join(staging, "phingoo"));
		put(
			join(staging, "phingoo", "legacy-migration.json"),
			marker("phingoo-inner"),
		);
		expect(runLegacyMigration(a, deps())).toEqual(PROCEED);
		expect(snapshotTree(a)).toEqual(publishedTree("inner", "phingoo-inner"));
	});
});

describe("staging provenance", () => {
	/** Names a provenance file inside the source tree could have collided with. */
	const LOOKALIKES = {
		".phingoo-migration-source": "user-a",
		".phingoo-migration-source.tmp": "user-b",
		"Phingoo.migrating-inner": "user-c",
	};

	it("keeps user files that look like migration internals (rule 3)", () => {
		const a = makeAppData();
		seedUserData(join(a, "ai-14all"), "old");
		for (const [name, v] of Object.entries(LOOKALIKES)) {
			put(join(a, "ai-14all", name), v);
		}
		expect(runLegacyMigration(a, deps())).toEqual(PROCEED);
		const expected = publishedTree("old", "ai-14all");
		for (const [name, v] of Object.entries(LOOKALIKES)) {
			expected[`Phingoo/${name}`] = v;
		}
		expect(snapshotTree(a)).toEqual(expected);
	});

	it("keeps user files that look like migration internals (rule 4)", () => {
		const a = makeAppData();
		seedUserData(join(a, "Phingoo"), "inner");
		for (const [name, v] of Object.entries(LOOKALIKES)) {
			put(join(a, "Phingoo", name), v);
		}
		expect(runLegacyMigration(a, deps())).toEqual(PROCEED);
		const expected = publishedTree("inner", "phingoo-inner");
		for (const [name, v] of Object.entries(LOOKALIKES)) {
			expected[`Phingoo/${name}`] = v;
		}
		expect(snapshotTree(a)).toEqual(expected);
	});

	it("rule 4 stages under its own name and writes nothing into the source first", () => {
		const a = makeAppData();
		seedUserData(join(a, "Phingoo"), "inner");
		const ops: string[] = [];
		const fs: MigrationFs = {
			...nodeMigrationFs,
			writeFileAtomic(p, d) {
				ops.push(`write ${p.slice(a.length + 1)}`);
				nodeMigrationFs.writeFileAtomic(p, d);
			},
			rename(from, to) {
				ops.push(
					`rename ${from.slice(a.length + 1)} -> ${to.slice(a.length + 1)}`,
				);
				nodeMigrationFs.rename(from, to);
			},
		};
		runLegacyMigration(a, deps({ fs }));
		expect(ops[0]).toBe("rename Phingoo -> Phingoo.migrating-inner");
	});

	it("resumes an inner-only staging folder as phingoo-inner (rule 1)", () => {
		const a = makeAppData();
		seedUserData(join(a, "Phingoo.migrating-inner"), "inner");
		expect(runLegacyMigration(a, deps())).toEqual(PROCEED);
		expect(snapshotTree(a)).toEqual(publishedTree("inner", "phingoo-inner"));
	});

	it("fails closed, touching nothing, when both staging folders exist", () => {
		const a = makeAppData();
		seedUserData(join(a, "Phingoo.migrating"), "old");
		seedUserData(join(a, "Phingoo.migrating-inner"), "inner");
		const before = snapshotTree(a);
		expect(runLegacyMigration(a, deps())).toEqual({
			kind: "quit",
			reason: "failed",
			message: MESSAGES.failed(join(a, "Phingoo.migrating")),
		});
		expect(snapshotTree(a)).toEqual(before);
	});

	it.skipIf(!canDenyAccess)(
		"fails closed, publishing nothing, when stat of the inner legacy folder errors",
		() => {
			const a = makeAppData();
			const staging = join(a, "Phingoo.migrating-inner");
			seedUserData(staging, "inner");
			// staging/ai-14all resolves into a folder the user cannot search, so the
			// real adapter's stat (which follows links) fails with EACCES while every
			// other operation in staging still works. Treating that as "absent"
			// would skip step B and publish without the inner data.
			const locked = join(a, "locked");
			nodeMigrationFs.mkdirp(locked);
			nodeMigrationFs.rename(join(staging, "ai-14all"), join(locked, "inner"));
			symlinkSync(join(locked, "inner"), join(staging, "ai-14all"));
			const before = snapshotTree(a);
			chmodSync(locked, 0o000);
			let outcome;
			try {
				outcome = runLegacyMigration(a, deps());
			} finally {
				chmodSync(locked, 0o755);
			}
			expect(outcome).toEqual({
				kind: "quit",
				reason: "failed",
				message: MESSAGES.failed(staging),
			});
			expect(snapshotTree(a)).toEqual(before);
			expect(nodeMigrationFs.exists(join(a, "Phingoo"))).toBe(false);
		},
	);
});

describe("dangling Phingoo symlink", () => {
	const aside = `Phingoo-before-migration-${TS}`;

	function danglingNew(a: string): string {
		const target = join(a, "gone-target");
		symlinkSync(target, join(a, "Phingoo"));
		return target;
	}

	it("sets the link aside and publishes old data (rule 3)", () => {
		const a = makeAppData();
		seedUserData(join(a, "ai-14all"), "old");
		const target = danglingNew(a);
		expect(runLegacyMigration(a, deps())).toEqual(proceedWith(a, aside));
		expect(lstatSync(join(a, aside)).isSymbolicLink()).toBe(true);
		expect(readlinkSync(join(a, aside))).toBe(target);
		const tree = snapshotTree(join(a, "Phingoo"));
		expect(under("Phingoo", tree)).toEqual(publishedTree("old", "ai-14all"));
	});

	it("sets the link aside when it appears before publish (step D)", () => {
		const a = makeAppData();
		seedUserData(join(a, "Phingoo.migrating"), "old");
		danglingNew(a);
		expect(runLegacyMigration(a, deps())).toEqual(proceedWith(a, aside));
		expect(lstatSync(join(a, aside)).isSymbolicLink()).toBe(true);
		const tree = snapshotTree(join(a, "Phingoo"));
		expect(under("Phingoo", tree)).toEqual(publishedTree("old", "ai-14all"));
	});

	it("sets the link aside on a fresh install (rule 5)", () => {
		const a = makeAppData();
		danglingNew(a);
		expect(runLegacyMigration(a, deps())).toEqual(proceedWith(a, aside));
		expect(lstatSync(join(a, aside)).isSymbolicLink()).toBe(true);
		expect(
			readFileSync(
				join(a, "Phingoo", "phingoo", "legacy-migration.json"),
				"utf8",
			),
		).toBe(marker(null));
	});
});

describe("setAsideName", () => {
	it("formats the UTC timestamp and suffixes -2, -3 while taken", () => {
		const a = makeAppData();
		const p = "Phingoo-before-migration-";
		expect(setAsideName(nodeMigrationFs, a, p, NOW)).toBe(join(a, `${p}${TS}`));
		mkdirSync(join(a, `${p}${TS}`));
		expect(setAsideName(nodeMigrationFs, a, p, NOW)).toBe(
			join(a, `${p}${TS}-2`),
		);
		writeFileSync(join(a, `${p}${TS}-2`), "");
		expect(setAsideName(nodeMigrationFs, a, p, NOW)).toBe(
			join(a, `${p}${TS}-3`),
		);
	});
});
