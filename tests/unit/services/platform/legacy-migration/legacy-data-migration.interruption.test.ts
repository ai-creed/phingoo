import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	type MigrationDeps,
	type MigrationOutcome,
	runLegacyMigration,
} from "../../../../../services/platform/legacy-migration/legacy-data-migration";
import {
	type MigrationFs,
	nodeMigrationFs,
} from "../../../../../services/platform/legacy-migration/migration-fs";
import { acknowledgeNotices } from "../../../../../services/platform/legacy-migration/set-aside-notices";
import { faultFs } from "./helpers/fault-fs";
import {
	deps,
	makeAppData,
	NOW,
	putAll,
	TS,
	userDataFiles,
} from "./helpers/fixtures";
import { snapshotTree } from "./helpers/tree";

const OUTER_ASIDE = `Phingoo-before-migration-${TS}`;
const INNER_ASIDE = `Phingoo/phingoo-before-migration-${TS}`;
const MARKER = "Phingoo/phingoo/legacy-migration.json";
const DEV = { "settings.json": '{"s":"dev"}', "workspace-state.json": "dev" };

type Scenario = {
	name: string;
	/** appData-relative path -> content, written before the run. */
	seed: Record<string, string>;
	/** appData-relative files a wrapper fs writes just before D's `new` check. */
	late?: Record<string, string>;
	/** First matching [seedPrefix, finalPrefix] gives a file's migrated path. */
	moves: [string, string][];
	asideIds: string[];
	/** Rule 1 records from:"ai-14all"; the uninterrupted run records this. */
	from: "ai-14all" | "phingoo-inner";
};

function prefixed(
	prefix: string,
	files: Record<string, string>,
): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [k, v] of Object.entries(files)) out[`${prefix}/${k}`] = v;
	return out;
}

const OLD_MOVES: [string, string][] = [
	["ai-14all/ai-14all/", "Phingoo/phingoo/"],
	["ai-14all/", "Phingoo/"],
];

const SCENARIOS: Scenario[] = [
	{
		name: "plain",
		seed: prefixed("ai-14all", userDataFiles("old")),
		moves: OLD_MOVES,
		asideIds: [],
		from: "ai-14all",
	},
	{
		name: "outerConflict",
		seed: {
			...prefixed("ai-14all", userDataFiles("old")),
			...prefixed("Phingoo", DEV),
		},
		moves: [...OLD_MOVES, ["Phingoo/", `${OUTER_ASIDE}/`]],
		asideIds: [OUTER_ASIDE],
		from: "ai-14all",
	},
	{
		name: "lateConflict",
		seed: prefixed("ai-14all", userDataFiles("old")),
		late: prefixed("Phingoo", DEV),
		moves: [...OLD_MOVES, ["Phingoo/", `${OUTER_ASIDE}/`]],
		asideIds: [OUTER_ASIDE],
		from: "ai-14all",
	},
	{
		name: "innerConflict",
		seed: {
			...prefixed("Phingoo", userDataFiles("inner")),
			"Phingoo/phingoo/other": "prior",
			"Phingoo/phingoo/xbp/identity.enc": "prior-id",
		},
		moves: [
			["Phingoo/ai-14all/", "Phingoo/phingoo/"],
			["Phingoo/phingoo/", `${INNER_ASIDE}/`],
			["Phingoo/", "Phingoo/"],
		],
		asideIds: [INNER_ASIDE],
		from: "phingoo-inner",
	},
];

/** Seeds a fresh appData; the returned base fs injects `late` once, through node fs. */
function seeded(s: Scenario): { a: string; base: MigrationFs } {
	const a = makeAppData();
	putAll(a, s.seed);
	const late = s.late;
	if (!late) return { a, base: nodeMigrationFs };
	const newDir = join(a, "Phingoo");
	let injected = false;
	const base: MigrationFs = {
		...nodeMigrationFs,
		exists(p) {
			if (
				!injected &&
				p === newDir &&
				nodeMigrationFs.exists(join(a, "Phingoo.migrating"))
			) {
				injected = true;
				putAll(a, late);
			}
			return nodeMigrationFs.exists(p);
		},
	};
	return { a, base };
}

function migratedPath(s: Scenario, rel: string): string {
	const move = s.moves.find(([from]) => rel.startsWith(from));
	if (!move) throw new Error(`no move for ${rel}`);
	return move[1] + rel.slice(move[0].length);
}

function noticeIds(outcome: MigrationOutcome): string[] {
	if (outcome.kind !== "proceed")
		throw new Error(`not proceed: ${outcome.kind}`);
	return outcome.notices.map((n) => n.id).sort();
}

const asideIdsIn = (tree: Record<string, string>): string[] =>
	Object.keys(tree)
		.filter((k) => /^(Phingoo\/)?[Pp]hingoo-before-migration-[^/]+$/.test(k))
		.sort();

function rerun(a: string, base: MigrationFs, pid: number): MigrationOutcome {
	const rerunDeps: Partial<MigrationDeps> = {
		fs: base,
		self: { pid, startTime: `T${pid}` },
		processStartTime: () => null,
	};
	return runLegacyMigration(a, deps(rerunDeps));
}

function reference(s: Scenario) {
	const { a, base } = seeded(s);
	const fs = faultFs(base, {});
	const outcome = runLegacyMigration(a, deps({ fs }));
	const rel = (op: string): string => op.replace(`${a}/`, "");
	const ops = fs.ops.map(rel);
	return {
		outcome,
		ops,
		tree: snapshotTree(a),
		publishIndex: ops.indexOf("rename Phingoo.migrating"),
		/** Step A renames old (rule 3) or new (rule 4) to staging. */
		stepAIndex: ops.indexOf(
			s.from === "phingoo-inner" ? "rename Phingoo" : "rename ai-14all",
		),
	};
}

describe.each(SCENARIOS)("interruption matrix: $name", (s) => {
	const ref = reference(s);
	const ks = Array.from({ length: ref.publishIndex + 1 }, (_, k) => k);

	it("reference run publishes and reports its set-aside folders", () => {
		expect(ref.publishIndex).toBeGreaterThan(ref.stepAIndex);
		expect(ref.stepAIndex).toBeGreaterThan(0);
		expect(ref.ops[0]).toBe("createExclusive Phingoo.migration.lock");
		expect(noticeIds(ref.outcome)).toEqual(s.asideIds);
		expect(asideIdsIn(ref.tree)).toEqual(s.asideIds);
		expect(JSON.parse(ref.tree[MARKER]).from).toBe(s.from);
	});

	/** Rule 1 cannot tell old from new and records from:"ai-14all". */
	function expectedTree(k: number): Record<string, string> {
		if (k <= ref.stepAIndex) return ref.tree;
		const marker = { from: "ai-14all", completedAt: NOW.toISOString() };
		return {
			...ref.tree,
			[MARKER]: JSON.stringify({ ...marker, noticesShown: [] }),
		};
	}

	function assertRecovered(a: string, k: number, outcome: MigrationOutcome) {
		const tree = snapshotTree(a);
		expect(tree).toEqual(expectedTree(k));
		for (const [rel, content] of Object.entries({ ...s.seed, ...s.late })) {
			if (rel.endsWith(".enc")) continue;
			expect(tree[migratedPath(s, rel)], rel).toBe(content);
		}
		expect(noticeIds(outcome)).toEqual(asideIdsIn(ref.tree));
	}

	function assertAcknowledged(
		a: string,
		base: MigrationFs,
		outcome: MigrationOutcome,
	) {
		acknowledgeNotices(a, noticeIds(outcome), nodeMigrationFs);
		const acked = snapshotTree(a);
		expect(rerun(a, base, 3)).toEqual({ kind: "proceed", notices: [] });
		expect(snapshotTree(a)).toEqual(acked);
		if (s.name === "innerConflict") {
			expect(acked[INNER_ASIDE]).toBe("<dir>");
			expect(acked[`${INNER_ASIDE}/other`]).toBe("prior");
		}
	}

	it.each(ks)("crash after %i ops quits, rerun recovers", (k) => {
		const { a, base } = seeded(s);
		const crashed = runLegacyMigration(
			a,
			deps({ fs: faultFs(base, { dieAfter: k }) }),
		);
		expect(crashed.kind).toBe("quit");
		const outcome = rerun(a, base, 2);
		expect(outcome.kind).toBe("proceed");
		assertRecovered(a, k, outcome);
		assertAcknowledged(a, base, outcome);
	});

	it("crash after publish, before E: notices show on the next launch", () => {
		const { a, base } = seeded(s);
		const crashed = runLegacyMigration(
			a,
			deps({ fs: faultFs(base, { dieAfter: ref.publishIndex + 1 }) }),
		);
		expect(crashed).toEqual({ kind: "proceed", notices: [] });
		const outcome = rerun(a, base, 2);
		assertRecovered(a, 0, outcome);
		assertAcknowledged(a, base, outcome);
	});
});

describe("re-pair", () => {
	const ENC = ["identity.enc", "paired-device.enc", "push-token.enc"];
	const xbp = (a: string): string => join(a, "Phingoo", "phingoo", "xbp");

	function rePairAndRelaunch(a: string): void {
		const files = Object.fromEntries(ENC.map((n) => [n, `new-${n}`]));
		putAll(xbp(a), files);
		const before = ENC.map((n) => readFileSync(join(xbp(a), n)));
		expect(rerun(a, nodeMigrationFs, 9)).toEqual({
			kind: "proceed",
			notices: [],
		});
		expect(ENC.map((n) => readFileSync(join(xbp(a), n)))).toEqual(before);
		expect(before.map((b) => b.toString())).toEqual(ENC.map((n) => `new-${n}`));
	}

	function assertMigratedPairing(a: string): void {
		const tree = snapshotTree(a);
		for (const n of ENC)
			expect(tree[`Phingoo/phingoo/xbp/${n}`]).toBeUndefined();
		expect(tree["Phingoo/phingoo/xbp/audit.jsonl"]).toBe("audit-old");
	}

	it("drops legacy pairing files and never touches a new pairing", () => {
		const a = makeAppData();
		putAll(a, prefixed("ai-14all", userDataFiles("old")));
		expect(runLegacyMigration(a, deps()).kind).toBe("proceed");
		assertMigratedPairing(a);
		rePairAndRelaunch(a);
	});

	it("crash during C, resume, re-pair, relaunch keeps the new pairing", () => {
		const s = SCENARIOS[0];
		const ref = reference(s);
		const encOps = ref.ops
			.map((op, i) => [op, i] as const)
			.filter(([op]) => /^unlinkIfExists .*\.enc$/.test(op));
		expect(encOps).toHaveLength(3);
		const { a } = seeded(s);
		const crashed = runLegacyMigration(
			a,
			deps({ fs: faultFs(nodeMigrationFs, { dieAfter: encOps[1][1] }) }),
		);
		expect(crashed.kind).toBe("quit");
		const staged = snapshotTree(a);
		expect(
			staged["Phingoo.migrating/phingoo/xbp/identity.enc"],
		).toBeUndefined();
		expect(staged["Phingoo.migrating/phingoo/xbp/paired-device.enc"]).toBe(
			"pd-old",
		);
		expect(rerun(a, nodeMigrationFs, 2).kind).toBe("proceed");
		assertMigratedPairing(a);
		rePairAndRelaunch(a);
	});
});
