import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runLegacyMigration } from "../../../../../services/platform/legacy-migration/legacy-data-migration";
import {
	type MigrationFs,
	nodeMigrationFs,
} from "../../../../../services/platform/legacy-migration/migration-fs";
import {
	acknowledgeNotices,
	collectPendingNotices,
} from "../../../../../services/platform/legacy-migration/set-aside-notices";
import { deps, makeAppData, put, TS } from "./helpers/fixtures";

function outerSetAside(a: string): string {
	put(join(a, "ai-14all", "workspace-state.json"), "old");
	put(join(a, "Phingoo", "workspace-state.json"), "new");
	return join(a, `Phingoo-before-migration-${TS}`);
}

describe("set-aside notices", () => {
	it("reports an outer set-aside once with the exact message", () => {
		const a = makeAppData();
		const aside = outerSetAside(a);
		const outcome = runLegacyMigration(a, deps());
		expect(outcome).toEqual({
			kind: "proceed",
			notices: [
				{
					id: `Phingoo-before-migration-${TS}`,
					message: `Phingoo loaded your ai-14all data. The Phingoo data that was here before is kept in ${aside}.`,
				},
			],
		});
	});

	it("reports an inner set-aside under Phingoo/", () => {
		const a = makeAppData();
		put(join(a, "ai-14all", "workspace-state.json"), "old");
		put(join(a, "ai-14all", "ai-14all", "mcp-port"), "1");
		put(join(a, "ai-14all", "phingoo", "other"), "x");
		const outcome = runLegacyMigration(a, deps());
		const id = `Phingoo/phingoo-before-migration-${TS}`;
		expect(outcome).toEqual({
			kind: "proceed",
			notices: [
				{
					id,
					message: `Phingoo loaded your ai-14all data. The Phingoo data that was here before is kept in ${join(a, id)}.`,
				},
			],
		});
	});

	it("stops reporting after acknowledgement and keeps the folder", () => {
		const a = makeAppData();
		const aside = outerSetAside(a);
		const { notices } = runLegacyMigration(a, deps()) as {
			notices: { id: string }[];
		};
		acknowledgeNotices(
			a,
			notices.map((n) => n.id),
			nodeMigrationFs,
		);
		acknowledgeNotices(a, [notices[0].id], nodeMigrationFs);
		expect(collectPendingNotices(a, nodeMigrationFs)).toEqual([]);
		expect(existsSync(aside)).toBe(true);
		expect(runLegacyMigration(a, deps())).toEqual({
			kind: "proceed",
			notices: [],
		});
	});

	it("replays the notice on the next run when never acknowledged", () => {
		const a = makeAppData();
		outerSetAside(a);
		const first = runLegacyMigration(a, deps());
		const second = runLegacyMigration(a, deps());
		expect(second).toEqual(first);
		expect(collectPendingNotices(a, nodeMigrationFs)).toHaveLength(1);
	});

	it("acknowledge is a no-op when not migrated", () => {
		const a = makeAppData();
		acknowledgeNotices(a, ["x"], nodeMigrationFs);
		expect(existsSync(join(a, "Phingoo"))).toBe(false);
	});

	it("deletes a stray disposable old folder without a notice", () => {
		const a = makeAppData();
		runLegacyMigration(a, deps());
		put(join(a, "ai-14all", "Cache", "data_0"), "c");
		expect(runLegacyMigration(a, deps())).toEqual({
			kind: "proceed",
			notices: [],
		});
		expect(existsSync(join(a, "ai-14all"))).toBe(false);
	});

	it("keeps a stray populated old folder and notifies once", () => {
		const a = makeAppData();
		runLegacyMigration(a, deps());
		const old = join(a, "ai-14all");
		put(join(old, "workspace-state.json"), "s");
		const outcome = runLegacyMigration(a, deps());
		expect(outcome).toEqual({
			kind: "proceed",
			notices: [
				{
					id: "stray:ai-14all",
					message: `An ai-14all data folder at ${old} was created after the move to Phingoo; Phingoo does not read it`,
				},
			],
		});
		acknowledgeNotices(a, ["stray:ai-14all"], nodeMigrationFs);
		expect(runLegacyMigration(a, deps())).toEqual({
			kind: "proceed",
			notices: [],
		});
		expect(existsSync(old)).toBe(true);
	});

	it("ignores a stray old folder while the legacy app runs", () => {
		const a = makeAppData();
		runLegacyMigration(a, deps());
		put(join(a, "ai-14all", "Cache", "data_0"), "c");
		const outcome = runLegacyMigration(
			a,
			deps({ isLegacyAppRunning: () => true }),
		);
		expect(outcome).toEqual({ kind: "proceed", notices: [] });
		expect(existsSync(join(a, "ai-14all", "Cache", "data_0"))).toBe(true);
	});

	it("keeps outer notices when scanning the inner location throws", () => {
		const a = makeAppData();
		const aside = outerSetAside(a);
		runLegacyMigration(a, deps());
		const fs: MigrationFs = {
			...nodeMigrationFs,
			readdir(p) {
				if (p === join(a, "Phingoo")) throw new Error("EIO");
				return nodeMigrationFs.readdir(p);
			},
		};
		const logs: string[] = [];
		expect(collectPendingNotices(a, fs, (e) => logs.push(e))).toEqual([
			{
				id: `Phingoo-before-migration-${TS}`,
				message: `Phingoo loaded your ai-14all data. The Phingoo data that was here before is kept in ${aside}.`,
			},
		]);
		expect(logs).toEqual(["migration.notices-scan-error"]);
		expect(collectPendingNotices(a, fs)).toHaveLength(1);
		const runLogs: string[] = [];
		const outcome = runLegacyMigration(
			a,
			deps({ fs, log: (e) => runLogs.push(e) }),
		);
		expect(outcome.kind === "proceed" && outcome.notices).toHaveLength(1);
		expect(runLogs).toContain("migration.notices-scan-error");
	});

	it("never changes kind when the stray rule throws, and keeps earlier notices", () => {
		const a = makeAppData();
		outerSetAside(a);
		runLegacyMigration(a, deps());
		put(join(a, "ai-14all", "workspace-state.json"), "s");
		const logs: string[] = [];
		const outcome = runLegacyMigration(
			a,
			deps({
				log: (e) => logs.push(e),
				isLegacyAppRunning: () => {
					throw new Error("boom");
				},
			}),
		);
		expect(outcome.kind).toBe("proceed");
		expect(outcome.kind === "proceed" && outcome.notices).toHaveLength(1);
		expect(logs).toContain("migration.notices-error");
	});
});
