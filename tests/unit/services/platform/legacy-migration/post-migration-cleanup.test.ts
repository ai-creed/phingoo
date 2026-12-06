import { mkdirSync, mkdtempSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { nodeMigrationFs } from "../../../../../services/platform/legacy-migration/migration-fs";
import {
	moveLegacyLogs,
	removeLegacyCodeNavCache,
} from "../../../../../services/platform/legacy-migration/post-migration-cleanup";

function home(): string {
	return mkdtempSync(join(tmpdir(), "cleanup-"));
}
const logsDir = (h: string, n: string) => join(h, "Library", "Logs", n);

describe("moveLegacyLogs", () => {
	it("renames the logs folder on darwin", () => {
		const h = home();
		mkdirSync(logsDir(h, "ai-14all"), { recursive: true });
		writeFileSync(join(logsDir(h, "ai-14all"), "a.log"), "x");
		moveLegacyLogs({
			platform: "darwin",
			homedir: h,
			fs: nodeMigrationFs,
			log: vi.fn(),
		});
		expect(existsSync(logsDir(h, "ai-14all"))).toBe(false);
		expect(existsSync(join(logsDir(h, "Phingoo"), "a.log"))).toBe(true);
	});
	it("does nothing on linux", () => {
		const h = home();
		mkdirSync(logsDir(h, "ai-14all"), { recursive: true });
		moveLegacyLogs({
			platform: "linux",
			homedir: h,
			fs: nodeMigrationFs,
			log: vi.fn(),
		});
		expect(existsSync(logsDir(h, "ai-14all"))).toBe(true);
		expect(existsSync(logsDir(h, "Phingoo"))).toBe(false);
	});
	it("replaces an empty target folder with the source", () => {
		const h = home();
		mkdirSync(logsDir(h, "ai-14all"), { recursive: true });
		writeFileSync(join(logsDir(h, "ai-14all"), "a.log"), "x");
		mkdirSync(logsDir(h, "Phingoo"), { recursive: true });
		moveLegacyLogs({
			platform: "darwin",
			homedir: h,
			fs: nodeMigrationFs,
			log: vi.fn(),
		});
		expect(existsSync(logsDir(h, "ai-14all"))).toBe(false);
		expect(existsSync(join(logsDir(h, "Phingoo"), "a.log"))).toBe(true);
	});
	it("leaves the source when the target has content", () => {
		const h = home();
		mkdirSync(logsDir(h, "ai-14all"), { recursive: true });
		mkdirSync(logsDir(h, "Phingoo"), { recursive: true });
		writeFileSync(join(logsDir(h, "Phingoo"), "b.log"), "y");
		expect(() =>
			moveLegacyLogs({
				platform: "darwin",
				homedir: h,
				fs: nodeMigrationFs,
				log: vi.fn(),
			}),
		).not.toThrow();
		expect(existsSync(logsDir(h, "ai-14all"))).toBe(true);
		expect(existsSync(join(logsDir(h, "Phingoo"), "b.log"))).toBe(true);
	});
	it("does nothing when the source is missing", () => {
		const h = home();
		const rename = vi.fn();
		moveLegacyLogs({
			platform: "darwin",
			homedir: h,
			fs: { ...nodeMigrationFs, rename },
			log: vi.fn(),
		});
		expect(rename).not.toHaveBeenCalled();
	});
	it("swallows and logs a rename failure", () => {
		const h = home();
		mkdirSync(logsDir(h, "ai-14all"), { recursive: true });
		const log = vi.fn();
		const fs = {
			...nodeMigrationFs,
			rename: () => {
				throw new Error("EPERM");
			},
		};
		expect(() =>
			moveLegacyLogs({ platform: "darwin", homedir: h, fs, log }),
		).not.toThrow();
		expect(log).toHaveBeenCalled();
	});
});

describe("removeLegacyCodeNavCache", () => {
	it("removes the old cache", () => {
		const h = home();
		const cache = join(h, ".cache", "ai-14all");
		mkdirSync(join(cache, "sub"), { recursive: true });
		removeLegacyCodeNavCache({ homedir: h, fs: nodeMigrationFs, log: vi.fn() });
		expect(existsSync(cache)).toBe(false);
	});
	it("does not throw when the cache is missing", () => {
		expect(() =>
			removeLegacyCodeNavCache({
				homedir: home(),
				fs: nodeMigrationFs,
				log: vi.fn(),
			}),
		).not.toThrow();
	});
	it("swallows and logs a removal failure", () => {
		const h = home();
		mkdirSync(join(h, ".cache", "ai-14all"), { recursive: true });
		const log = vi.fn();
		const fs = {
			...nodeMigrationFs,
			rmTree: () => {
				throw new Error("EBUSY");
			},
		};
		expect(() =>
			removeLegacyCodeNavCache({ homedir: h, fs, log }),
		).not.toThrow();
		expect(log).toHaveBeenCalled();
	});
});
