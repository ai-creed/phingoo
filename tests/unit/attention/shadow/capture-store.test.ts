// @vitest-environment node
import { type ChildProcess, spawn } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { lstat, open, readdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	type CaptureFs,
	type CaptureRecord,
	CaptureStore,
} from "../../../../services/attention/shadow/capture-store";

const native = vi.hoisted(() => ({ broken: false }));

vi.mock("better-sqlite3", async (importOriginal) => {
	const actual = await importOriginal<{
		default: new (...a: never[]) => object;
	}>();
	return {
		default: class extends actual.default {
			constructor(...args: never[]) {
				if (native.broken) {
					throw Object.assign(new Error("wrong NODE_MODULE_VERSION"), {
						code: "ERR_DLOPEN_FAILED",
					});
				}
				super(...args);
			}
		},
	};
});

const DAY = 24 * 60 * 60 * 1000;
const START = Date.parse("2026-03-10T12:00:00Z");
const MIB = 1024 * 1024;

const stores: CaptureStore[] = [];
afterEach(() => {
	for (const store of stores.splice(0)) store.stop();
	native.broken = false;
});

function folder(): string {
	return join(mkdtempSync(join(tmpdir(), "cap-")), "c");
}

function openStore(
	dir: string,
	maxBytes = MIB,
	deps: Parameters<typeof CaptureStore.open>[1] = {},
): CaptureStore | null {
	const store = CaptureStore.open(
		{ dir, maxBytes, retentionDays: 7 },
		{ now: () => START, warn: () => {}, ...deps },
	);
	if (store) stores.push(store);
	return store;
}

function mustOpen(...args: Parameters<typeof openStore>): CaptureStore {
	const store = openStore(...args);
	if (!store) throw new Error("the store did not open");
	return store;
}

/** A record whose line is about `size` bytes; `tag` finds it again. */
function record(tag: string, size = 100, filler = "x"): CaptureRecord {
	return {
		type: "shown",
		ts: START,
		worktreeId: tag,
		state: "ready",
		source: filler.repeat(Math.max(0, size - 80 - tag.length)),
	};
}

function eventFiles(dir: string): string[] {
	return readdirSync(dir)
		.filter((name) => name.startsWith("events-"))
		.sort();
}

function folderBytes(dir: string): number {
	return eventFiles(dir).reduce(
		(sum, name) => sum + statSync(join(dir, name)).size,
		0,
	);
}

function allText(dir: string): string {
	return eventFiles(dir)
		.filter((name) => statSync(join(dir, name)).isFile())
		.map((name) => readFileSync(join(dir, name), "utf8"))
		.join("");
}

const realFs: CaptureFs = {
	readdir: (path) => readdir(path),
	lstat: (path) => lstat(path),
	unlink: (path) => unlink(path),
	open: (path, flags, mode) => open(path, flags, mode),
};

/** `realFs` with every file write replaced. */
function fsWriting(
	write: (
		data: Uint8Array,
		real: (data: Uint8Array) => Promise<void>,
	) => Promise<void>,
): CaptureFs {
	return {
		...realFs,
		open: async (path, flags, mode) => {
			const handle = await open(path, flags, mode);
			return {
				chmod: (m) => handle.chmod(m),
				writeFile: (data) => write(data, (d) => handle.writeFile(d)),
				close: () => handle.close(),
			};
		},
	};
}

/** Holds the first write until `release` is called. */
function heldFs() {
	let release!: () => void;
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	let started!: () => void;
	const writing = new Promise<void>((resolve) => {
		started = resolve;
	});
	const fs = fsWriting(async (data, real) => {
		started();
		await held;
		await real(data);
	});
	return { fs, writing, release };
}

const LOCKER = `
const Database = require("better-sqlite3");
try {
	const db = new Database(process.argv[1], { timeout: 0 });
	db.pragma("journal_mode = MEMORY");
	db.exec("BEGIN EXCLUSIVE");
	console.log("ready");
	setInterval(() => db.name, 1000);
} catch (error) {
	console.log(error.code);
	process.exit(0);
}
`;

/** A second process that tries the lock; `said` is its first line. */
async function locker(
	dir: string,
): Promise<{ child: ChildProcess; said: string }> {
	const child = spawn(
		process.execPath,
		["-e", LOCKER, join(dir, "writer.lock")],
		{ stdio: ["ignore", "pipe", "inherit"] },
	);
	const said = await new Promise<string>((resolve, reject) => {
		let out = "";
		child.stdout?.on("data", (chunk: Buffer) => {
			out += chunk.toString();
			if (out.includes("\n")) resolve(out.trim());
		});
		child.once("error", reject);
		child.once("exit", () => resolve(out.trim()));
	});
	return { child, said };
}

async function kill(child: ChildProcess): Promise<void> {
	if (child.exitCode !== null || child.signalCode !== null) return;
	const gone = new Promise((resolve) => child.once("exit", resolve));
	child.kill("SIGKILL");
	await gone;
}

describe("CaptureStore", () => {
	it("writes one JSON line per record into a dated file", async () => {
		const dir = folder();
		const store = mustOpen(dir);
		store.append(record("one"));
		store.append(record("two"));
		await store.flush();
		expect(eventFiles(dir)).toEqual(["events-2026-03-10.1.jsonl"]);
		const lines = allText(dir).trimEnd().split("\n");
		expect(lines.map((l) => JSON.parse(l))).toEqual([
			record("one"),
			record("two"),
		]);
	});

	it("never exceeds the cap", async () => {
		const dir = folder();
		const cap = 100 * 1024;
		const store = mustOpen(dir, cap);
		for (let i = 0; i < 256; i++) {
			store.append(record(`r${i}`, 4 * 1024));
			await store.flush();
			expect(folderBytes(dir)).toBeLessThanOrEqual(cap);
		}
		expect(allText(dir)).toContain('"r255"');
		expect(allText(dir)).not.toContain('"r0"');
		for (const name of eventFiles(dir)) {
			expect(statSync(join(dir, name)).size).toBeLessThanOrEqual(cap / 4);
		}
	});

	it("starts a new file at 5 MiB", async () => {
		const dir = folder();
		const store = mustOpen(dir, 200 * MIB);
		for (let i = 0; i < 6; i++) store.append(record(`r${i}`, MIB));
		await store.flush();
		expect(eventFiles(dir)).toHaveLength(2);
	});

	it("counts bytes, not characters", async () => {
		const dir = folder();
		const cap = 4 * 1024;
		const store = mustOpen(dir, cap);
		for (let i = 0; i < 20; i++) store.append(record(`r${i}`, 500, "€"));
		await store.flush();
		expect(folderBytes(dir)).toBeLessThanOrEqual(cap);
		expect(allText(dir)).toContain('"r19"');
	});

	it("a record larger than the cap is dropped", async () => {
		const dir = folder();
		const store = mustOpen(dir, 2 * 1024);
		store.append(record("kept", 200));
		store.append(record("huge", 3 * 1024));
		store.append(record("after", 200));
		await store.flush();
		expect(allText(dir)).toContain('"kept"');
		expect(allText(dir)).toContain('"after"');
		expect(allText(dir)).not.toContain('"huge"');
	});

	it("evicts by date, then by number, and counts earlier runs", async () => {
		const dir = folder();
		mkdirSync(dir);
		const old = "o".repeat(999) + "\n";
		for (const name of [
			"events-2026-03-09.10.jsonl",
			"events-2026-03-09.9.jsonl",
			"events-2026-03-08.11.jsonl",
		]) {
			writeFileSync(join(dir, name), old);
		}
		const store = mustOpen(dir, 3200);
		store.append(record("a", 500));
		await store.flush();
		expect(eventFiles(dir)).toEqual([
			"events-2026-03-09.10.jsonl",
			"events-2026-03-09.9.jsonl",
			"events-2026-03-10.1.jsonl",
		]);
		store.append(record("b", 800));
		await store.flush();
		expect(eventFiles(dir)).not.toContain("events-2026-03-09.9.jsonl");
		expect(eventFiles(dir)).toContain("events-2026-03-09.10.jsonl");
	});

	it("leaves everything it did not create alone", async () => {
		const dir = folder();
		mkdirSync(dir);
		chmodSync(dir, 0o755);
		const others = [
			"notes.txt",
			"events-2020-01-01.1.jsonl.bak",
			"events-mine",
		];
		for (const name of others) {
			writeFileSync(join(dir, name), "m".repeat(100));
			chmodSync(join(dir, name), 0o644);
		}
		mkdirSync(join(dir, "events-2020-01-01.2.jsonl"));
		writeFileSync(join(dir, "target"), "t");
		symlinkSync(join(dir, "target"), join(dir, "events-2020-01-01.3.jsonl"));
		const store = mustOpen(dir, 1024);
		for (let i = 0; i < 10; i++) store.append(record(`r${i}`, 300));
		await store.flush();
		for (const name of others) {
			expect(readFileSync(join(dir, name), "utf8")).toBe("m".repeat(100));
			expect(statSync(join(dir, name)).mode & 0o777).toBe(0o644);
		}
		expect(existsSync(join(dir, "events-2020-01-01.2.jsonl"))).toBe(true);
		expect(existsSync(join(dir, "events-2020-01-01.3.jsonl"))).toBe(true);
		expect(statSync(dir).mode & 0o777).toBe(0o755);
		expect(allText(dir)).toContain('"r9"');
	});

	it("only one writer is admitted to a folder", async () => {
		const dir = folder();
		mkdirSync(dir);
		const cap = 64 * 1024;
		writeFileSync(
			join(dir, "events-2026-03-09.1.jsonl"),
			"o".repeat(cap - 10 * 1024),
		);
		const warn = vi.fn();
		const a = openStore(dir, cap, { warn });
		const b = openStore(dir, cap, { warn });
		a?.append(record("a", 8 * 1024));
		b?.append(record("b", 8 * 1024));
		await a?.flush();
		await b?.flush();
		expect([a, b].filter(Boolean)).toHaveLength(1);
		expect(folderBytes(dir)).toBeLessThanOrEqual(cap);
		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn.mock.calls[0]?.[0]).toContain("another instance is writing");
		expect(warn.mock.calls[0]?.[0]).toContain("PHINGOO_ATTENTION_EVAL_DIR");
	});

	it("a second process is refused until the first one dies", async () => {
		const dir = folder();
		mkdirSync(dir);
		const { child, said } = await locker(dir);
		try {
			expect(said).toBe("ready");
			const warn = vi.fn();
			expect(openStore(dir, MIB, { warn })).toBeNull();
			expect(warn).toHaveBeenCalledTimes(1);
			expect(warn.mock.calls[0]?.[0]).toContain("another instance");
			await kill(child);
			expect(openStore(dir)).not.toBeNull();
		} finally {
			await kill(child);
		}
	});

	it("a refused open in the same process leaves the lock in place", async () => {
		const dir = folder();
		mustOpen(dir);
		expect(openStore(dir)).toBeNull();
		expect(openStore(dir)).toBeNull();
		const { child, said } = await locker(dir);
		try {
			expect(said).toBe("SQLITE_BUSY");
		} finally {
			await kill(child);
		}
	});

	it("a new run starts a new file", async () => {
		const dir = folder();
		mkdirSync(dir);
		const torn = '{"type":"shown","wor';
		writeFileSync(join(dir, "events-2026-03-10.9.jsonl"), torn);
		const first = mustOpen(dir);
		first.append(record("first"));
		await first.flush();
		first.stop();
		const second = mustOpen(dir);
		second.append(record("second"));
		await second.flush();
		expect(readFileSync(join(dir, "events-2026-03-10.9.jsonl"), "utf8")).toBe(
			torn,
		);
		expect(eventFiles(dir)).toEqual([
			"events-2026-03-10.10.jsonl",
			"events-2026-03-10.11.jsonl",
			"events-2026-03-10.9.jsonl",
		]);
	});

	it("starts a new file on a new UTC day", async () => {
		const dir = folder();
		let now = Date.parse("2026-03-10T23:59:59Z");
		const store = mustOpen(dir, MIB, { now: () => now });
		store.append(record("before"));
		await store.flush();
		now += 2000;
		store.append(record("after"));
		await store.flush();
		expect(eventFiles(dir)).toEqual([
			"events-2026-03-10.1.jsonl",
			"events-2026-03-11.1.jsonl",
		]);
	});

	it("expires old files when it opens", async () => {
		const dir = folder();
		mkdirSync(dir);
		writeFileSync(join(dir, "events-2026-03-03.1.jsonl"), "old\n");
		writeFileSync(join(dir, "events-2026-03-04.1.jsonl"), "young\n");
		await mustOpen(dir).flush();
		expect(eventFiles(dir)).toEqual(["events-2026-03-04.1.jsonl"]);
	});

	it("expires old files while running", async () => {
		const dir = folder();
		let now = START;
		const store = mustOpen(dir, MIB, { now: () => now });
		store.append(record("old"));
		await store.flush();
		now += 8 * DAY;
		store.append(record("new"));
		await store.flush();
		expect(eventFiles(dir)).toEqual(["events-2026-03-18.1.jsonl"]);
	});

	it("checks expiry at most once an hour", async () => {
		const dir = folder();
		let now = START;
		const store = mustOpen(dir, MIB, { now: () => now });
		await store.flush();
		const stale = join(dir, "events-2026-01-01.1.jsonl");
		writeFileSync(stale, "old\n");
		now += 59 * 60 * 1000;
		store.append(record("a"));
		await store.flush();
		expect(existsSync(stale)).toBe(true);
		now += 60 * 1000;
		store.append(record("b"));
		await store.flush();
		expect(existsSync(stale)).toBe(false);
	});

	it("drops records past a full queue and says how many", async () => {
		const dir = folder();
		const store = mustOpen(dir, 10 * MIB);
		for (let i = 0; i < 1003; i++) store.append(record(`r${i}`));
		await store.flush();
		const lines = allText(dir)
			.trimEnd()
			.split("\n")
			.map((l) => JSON.parse(l));
		expect(lines).toHaveLength(1001);
		expect(lines[999].worktreeId).toBe("r999");
		expect(lines[1000]).toEqual({ type: "dropped", ts: START, count: 3 });
	});

	it("stop drops queued and later records", async () => {
		const dir = folder();
		const store = mustOpen(dir);
		await store.flush();
		const before = readdirSync(dir);
		for (const tag of ["a", "b", "c"]) store.append(record(tag));
		store.stop();
		store.stop();
		store.append(record("d"));
		await store.flush();
		expect(readdirSync(dir)).toEqual(before);
		expect(openStore(dir)).not.toBeNull();
	});

	it("stop keeps the lock until the write in flight has finished", async () => {
		const dir = folder();
		const { fs, writing, release } = heldFs();
		const store = mustOpen(dir, MIB, { fs });
		store.append(record("in-flight"));
		store.append(record("queued"));
		await writing;
		store.stop();
		let flushed = false;
		const done = store.flush().then(() => {
			flushed = true;
		});
		expect(openStore(dir)).toBeNull();
		await new Promise((resolve) => setImmediate(resolve));
		expect(flushed).toBe(false);
		release();
		await done;
		expect(allText(dir)).toContain('"in-flight"');
		expect(allText(dir)).not.toContain('"queued"');
		expect(openStore(dir)).not.toBeNull();
	});

	it("a failing disk disables capture quietly", async () => {
		const dir = folder();
		const warn = vi.fn();
		const write = vi.fn(async (data: Uint8Array, real) => {
			await real(data.subarray(0, 10));
			throw Object.assign(new Error("secret-text"), { code: "ENOSPC" });
		});
		const store = mustOpen(dir, MIB, { warn, fs: fsWriting(write) });
		expect(() => store.append(record("secret-text"))).not.toThrow();
		store.append(record("secret-text"));
		await store.flush();
		store.append(record("secret-text"));
		await store.flush();
		expect(write).toHaveBeenCalledTimes(1);
		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn.mock.calls[0]?.[0]).toContain("ENOSPC");
		expect(warn.mock.calls[0]?.[0]).not.toContain("secret-text");
		expect(folderBytes(dir)).toBe(10);
		expect(openStore(dir)).not.toBeNull();
	});

	it("a record that cannot be serialized is dropped", async () => {
		const dir = folder();
		const store = mustOpen(dir);
		const bad = { type: "shown", ts: 1n } as unknown as CaptureRecord;
		expect(() => store.append(bad)).not.toThrow();
		store.append(record("good"));
		await store.flush();
		expect(allText(dir)).toContain('"good"');
	});

	it("append does not touch the disk synchronously", async () => {
		const calls = vi.fn();
		const fs: CaptureFs = {
			readdir: (path) => (calls(), realFs.readdir(path)),
			lstat: (path) => (calls(), realFs.lstat(path)),
			unlink: (path) => (calls(), realFs.unlink(path)),
			open: (path, flags, mode) => (calls(), realFs.open(path, flags, mode)),
		};
		const store = mustOpen(folder(), MIB, { fs });
		await store.flush();
		calls.mockClear();
		store.append(record("a"));
		expect(calls).not.toHaveBeenCalled();
		await store.flush();
		expect(calls).toHaveBeenCalled();
	});

	it.each([0o000, 0o277])(
		"files are private to the user under umask %i",
		async (mask) => {
			const dir = join(folder(), "nested");
			const previous = process.umask(mask);
			try {
				const store = mustOpen(dir);
				store.append(record("a"));
				await store.flush();
			} finally {
				process.umask(previous);
			}
			expect(statSync(dir).mode & 0o777).toBe(0o700);
			expect(statSync(join(dir, "..")).mode & 0o777).toBe(0o700);
			expect(readdirSync(dir).sort()).toEqual([
				"events-2026-03-10.1.jsonl",
				"writer.lock",
			]);
			for (const name of readdirSync(dir)) {
				expect(statSync(join(dir, name)).mode & 0o777).toBe(0o600);
			}
		},
	);

	it.each([
		["a path that is a file", "ENOTDIR"],
		["an unwritable folder", "EACCES"],
		["a native module built for another ABI", "ERR_DLOPEN_FAILED"],
	])("gives null and one warning for %s", (kind, code) => {
		const dir = folder();
		if (kind === "a path that is a file") writeFileSync(dir, "x");
		else mkdirSync(dir);
		if (kind === "an unwritable folder") chmodSync(dir, 0o500);
		native.broken = code === "ERR_DLOPEN_FAILED";
		const warn = vi.fn();
		try {
			expect(openStore(dir, MIB, { warn })).toBeNull();
			expect(warn).toHaveBeenCalledTimes(1);
			expect(warn.mock.calls[0]?.[0]).toContain(code);
		} finally {
			if (kind !== "a path that is a file") chmodSync(dir, 0o700);
		}
	});
});
