// @vitest-environment node
import { type ChildProcess, spawn } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { lstat, open, readdir, readFile, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	type CaptureFs,
	type CaptureRecord,
	CaptureStore,
	removeExpiredCaptures,
} from "../../../../services/attention/shadow/capture-store";
import { EVERY_RECORD } from "./capture-records";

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
	const shown = {
		type: "shown" as const,
		ts: START,
		worktreeId: tag,
		state: "ready",
		source: "none",
		// No field of the store's holds any text of any length.
		pad: filler.repeat(Math.max(0, size - 93 - tag.length)),
	};
	return shown;
}

const SHOWN = '{"type":"shown","ts":1,"worktreeId":"w","state":"idle"';

/** `size` bytes as an earlier run of the store left them. */
function captured(size = 100): string {
	const start = `${SHOWN},"source":"none","pad":"`;
	return `${start.padEnd(size - 3, "o")}"}\n`;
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
	readStart: async (path) => /^.*\n?/.exec(await readFile(path, "utf8"))![0],
	open: (path, flags, mode) => open(path, flags, mode),
};

/** Holds each call for which `holds` is true until `release` is called. */
function gate(holds: () => boolean) {
	let release!: () => void;
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	let started!: () => void;
	const reached = new Promise<void>((resolve) => {
		started = resolve;
	});
	const pass = async () => {
		if (!holds()) return;
		started();
		await held;
	};
	return { pass, reached, release };
}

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
				stat: () => handle.stat(),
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
		const old = captured(1000);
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
			captured(cap - 10 * 1024),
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
		const torn = SHOWN;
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
		writeFileSync(join(dir, "events-2026-03-03.1.jsonl"), captured());
		writeFileSync(join(dir, "events-2026-03-04.1.jsonl"), captured());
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
		writeFileSync(stale, captured());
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
			readStart: (path) => (calls(), realFs.readStart(path)),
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

	it("refuses a folder whose lock file it cannot write", () => {
		const dir = folder();
		mkdirSync(dir);
		writeFileSync(join(dir, "writer.lock"), "");
		chmodSync(join(dir, "writer.lock"), 0o400);
		const warn = vi.fn();
		expect(openStore(dir, MIB, { warn })).toBeNull();
		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn.mock.calls[0]?.[0]).toContain("EACCES");
	});

	it.each([
		["does not exist yet", null],
		["is empty", ""],
		["holds something", "mine"],
	])("refuses a lock that is a link to a file that %s", (_what, content) => {
		const dir = folder();
		mkdirSync(dir);
		const elsewhere = join(dir, "../elsewhere");
		if (content !== null) writeFileSync(elsewhere, content, { mode: 0o644 });
		symlinkSync(elsewhere, join(dir, "writer.lock"));
		const warn = vi.fn();
		expect(openStore(dir, MIB, { warn })).toBeNull();
		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn.mock.calls[0]?.[0]).toContain("ELOOP");
		expect(existsSync(elsewhere)).toBe(content !== null);
		if (content !== null) {
			expect(readFileSync(elsewhere, "utf8")).toBe(content);
		}
	});

	it.each(["readdir", "unlink", "open"] as const)(
		"writes nothing when stop arrives during %s",
		async (call) => {
			const dir = folder();
			mkdirSync(dir);
			writeFileSync(join(dir, "events-2026-03-09.1.jsonl"), captured(900));
			let armed = false;
			const g = gate(() => armed);
			const unlinked = vi.fn();
			const fs: CaptureFs = {
				...realFs,
				readdir: async (path) => {
					if (call === "readdir") await g.pass();
					return realFs.readdir(path);
				},
				unlink: async (path) => {
					unlinked();
					if (call === "unlink") await g.pass();
					return realFs.unlink(path);
				},
				open: async (path, flags, mode) => {
					if (call === "open") await g.pass();
					return realFs.open(path, flags, mode);
				},
			};
			// Room for the old file or the record, not both.
			const store = mustOpen(dir, call === "open" ? MIB : 1000, { fs });
			await store.flush();
			armed = true;
			store.append(record("late", 200));
			await g.reached;
			store.stop();
			const done = store.flush();
			g.release();
			await done;
			expect(allText(dir)).not.toContain('"late"');
			// A file already being made when stop comes is left, empty.
			const old = "events-2026-03-09.1.jsonl";
			expect(eventFiles(dir)).toEqual(
				{
					readdir: [old],
					unlink: [],
					open: [old, "events-2026-03-10.1.jsonl"],
				}[call],
			);
			if (call === "readdir") expect(unlinked).not.toHaveBeenCalled();
			expect(openStore(dir)).not.toBeNull();
		},
	);

	it("a warning that throws does not escape or keep the lock", async () => {
		const dir = folder();
		const warn = vi.fn(() => {
			throw new Error("console is gone");
		});
		const fs = fsWriting(async () => {
			throw Object.assign(new Error(), { code: "ENOSPC" });
		});
		const store = mustOpen(dir, MIB, { warn, fs });
		store.append(record("a"));
		await store.flush();
		expect(warn).toHaveBeenCalledTimes(1);
		expect(openStore(dir)).not.toBeNull();
		expect(() => openStore(dir, MIB, { warn })).not.toThrow();
	});

	it("flush does not wait for records that arrive after it", async () => {
		const dir = folder();
		let late = 0;
		const fs = fsWriting(async (data, real) => {
			await real(data);
			if (late < 20) store.append(record(`late${late++}`));
		});
		const store: CaptureStore = mustOpen(dir, MIB, { fs });
		store.append(record("first"));
		await store.flush();
		expect(allText(dir).trimEnd().split("\n")).toHaveLength(1);
	});

	it("flush returns while the queue keeps overflowing", async () => {
		const dir = folder();
		let budget = 5000;
		const fs = fsWriting(async (data, real) => {
			await real(data);
			for (let i = 0; i < 2 && budget > 0; i++, budget--) {
				store.append(record("more"));
			}
		});
		const store: CaptureStore = mustOpen(dir, 10 * MIB, { fs });
		for (let i = 0; i < 1003; i++) store.append(record("first"));
		await store.flush();
		const lines = allText(dir).trimEnd().split("\n");
		// Each record queued before the flush, and at most one count for each.
		expect(lines.length).toBeLessThanOrEqual(2000);
		expect(lines.some((line) => line.includes('"dropped"'))).toBe(true);
	}, 30_000);

	it("applies a lowered cap when it opens", async () => {
		const dir = folder();
		mkdirSync(dir);
		for (const day of ["07", "08", "09"]) {
			writeFileSync(join(dir, `events-2026-03-${day}.1.jsonl`), captured(999));
		}
		await mustOpen(dir, 1500).flush();
		expect(eventFiles(dir)).toEqual(["events-2026-03-09.1.jsonl"]);
	});

	it.each(["events-mine", "events-2026-03-08.1.jsonl"])(
		"removes none of its own files when the others alone exceed the cap: %s",
		async (other) => {
			const dir = folder();
			mkdirSync(dir);
			writeFileSync(join(dir, other), "m".repeat(2000));
			writeFileSync(join(dir, "events-2026-03-09.1.jsonl"), captured(100));
			const store = mustOpen(dir, 1500);
			store.append(record("a"));
			await store.flush();
			expect(eventFiles(dir)).toEqual(
				[other, "events-2026-03-09.1.jsonl"].sort(),
			);
		},
	);

	/** Contents that are not the store's, in files named as if they were. */
	const STRANGE = [
		"x",
		"",
		"{",
		"day,events\n2020-01-01,3\n",
		'{"event":"login","ts":1577836800000}\n',
		'{"type":"click","ts":1577836800000}\n',
		'{"type":"report","id":7}\n',
		' {"type":"shown","ts":1}\n',
		'{"type":"report","ts":1577836800000,"id":7}\n',
		`${SHOWN},"source":"a shop window"}\n`,
		`${SHOWN},"source":"a shop window"}`,
		`${SHOWN}\n`,
		'{"type":"shown","ts":1,"kind":"poster","worktreeId":"w"',
	];

	/** What a crash can leave of the first record of a file. */
	const CUT_OFF = [
		`${SHOWN},"sou`,
		`${SHOWN.slice(0, -10)}`,
		'{"type":"snapshot","ts":1,"terminalSessionId":"t","reason":"random","frame":{"cols":1}',
		'{"type":"dropped","ts":1,"count":1',
	];

	it.each(CUT_OFF)("removes a file it could not finish: %j", async (text) => {
		const old = "events-2026-03-01.1.jsonl";
		const young = "events-2026-03-09.1.jsonl";
		const folders = [folder(), folder(), folder()];
		for (const dir of folders) {
			mkdirSync(dir);
			for (const name of [old, young]) writeFileSync(join(dir, name), text);
		}
		const [expired, capped, swept] = folders as [string, string, string];
		await mustOpen(expired).flush();
		await mustOpen(capped, text.length - 1).flush();
		await removeExpiredCaptures(
			{ env: {}, isPackaged: false, defaultDir: swept },
			{ now: () => START },
		);
		expect(eventFiles(expired)).toEqual([young]);
		expect(eventFiles(capped)).toEqual([]);
		expect(eventFiles(swept)).toEqual([young]);
	});

	it("reads a first record of any length a file can have", async () => {
		const dir = folder();
		mkdirSync(dir);
		const long = "events-2026-03-01.1.jsonl";
		const cut = "events-2026-03-01.2.jsonl";
		const endless = "events-2026-03-01.3.jsonl";
		const pad = `${SHOWN},"source":"none","pad":"${"x".repeat(2 * MIB)}`;
		writeFileSync(join(dir, long), `${pad}"}\n${captured()}`);
		writeFileSync(join(dir, cut), pad);
		writeFileSync(join(dir, endless), pad + "x".repeat(4 * MIB));
		await mustOpen(dir, 100 * MIB).flush();
		expect(eventFiles(dir)).toEqual([endless]);
	});

	it.each(STRANGE)(
		"never removes a file that only has a name like its own: %j",
		async (text) => {
			const dir = folder();
			mkdirSync(dir);
			const others = ["events-2020-01-01.1.jsonl", "events-2026-03-09.1.jsonl"];
			for (const name of others) writeFileSync(join(dir, name), text);
			writeFileSync(join(dir, "events-2020-01-01.2.jsonl"), captured());
			let now = START;
			const store = mustOpen(dir, 1024, { now: () => now });
			// Past the cap several times, then past every file's age.
			for (let i = 0; i < 12; i++) store.append(record(`r${i}`, 250));
			await store.flush();
			now += 30 * DAY;
			store.append(record("later", 250));
			await store.flush();
			expect(eventFiles(dir)).toEqual([...others, "events-2026-04-09.1.jsonl"]);
			for (const name of others) {
				expect(readFileSync(join(dir, name), "utf8")).toBe(text);
			}
		},
	);

	it("knows every type of record it writes again", async () => {
		for (const one of EVERY_RECORD) {
			const dir = folder();
			const first = mustOpen(dir);
			first.append(one);
			await first.flush();
			expect(eventFiles(dir), one.type).toHaveLength(1);
			first.stop();
			await mustOpen(dir, MIB, { now: () => START + 9 * DAY }).flush();
			expect(eventFiles(dir), one.type).toEqual([]);
		}
	});

	describe("a record is counted unless its file can be removed again", () => {
		const LIMIT = 5 * MIB;
		const bytes = (r: object) => Buffer.byteLength(`${JSON.stringify(r)}\n`);
		type Of<T> = Extract<CaptureRecord, { type: T }>;
		const [snapshot, shown, report] = (
			["snapshot", "shown", "report"] as const
		).map((type) => EVERY_RECORD.find((r) => r.type === type)!) as [
			Of<"snapshot">,
			Of<"shown">,
			Of<"report">,
		];
		/** A text that makes the line `size` bytes long. */
		const filling = (size: number, make: (text: string) => CaptureRecord) =>
			make("x".repeat(size - bytes(make(""))));
		const titled = (title: string): CaptureRecord => ({
			...snapshot,
			frame: { ...snapshot.frame, title },
		});
		const drawn = (line: string): CaptureRecord => ({
			...snapshot,
			frame: { ...snapshot.frame, lines: ["$", line] },
		});
		const replied = (conversationId: string): CaptureRecord => ({
			...report,
			attribution: {
				kind: "confirmed",
				terminalSessionId: "t",
				provider: "claude",
				conversationId,
				generation: 1,
				turn: 1,
				turnStartedAt: 1,
			},
		});
		const at = (ts: number): CaptureRecord => ({ ...shown, ts });
		const inTerminal = (terminalSessionId: string): CaptureRecord => ({
			...snapshot,
			terminalSessionId,
		});
		const inWorktree = (worktreeId: string): CaptureRecord => ({
			...shown,
			worktreeId,
		});

		it.each<[string, boolean, () => CaptureRecord]>([
			["a title of 5,243,094 bytes", false, () => filling(5_243_094, titled)],
			["a title of 5,313,094 bytes", false, () => filling(5_313_094, titled)],
			["a title of 6,291,670 bytes", false, () => filling(6_291_670, titled)],
			["a title up to the limit", true, () => filling(LIMIT, titled)],
			["a title one byte longer", false, () => filling(LIMIT + 1, titled)],
			["a cell up to the limit", true, () => filling(LIMIT, drawn)],
			["a cell one byte longer", false, () => filling(LIMIT + 1, drawn)],
			["another long ID", false, () => filling(LIMIT + 70_000, replied)],
			["many bytes in few characters", false, () => titled("€".repeat(2e6))],
			["a terminal ID", true, () => inTerminal("a".repeat(64))],
			["a long terminal ID", false, () => inTerminal("a".repeat(65))],
			["a terminal ID with a slash", false, () => inTerminal("a/b")],
			["no terminal ID", false, () => inTerminal("")],
			["a worktree ID", true, () => inWorktree("w".repeat(9_999))],
			["a long worktree ID", false, () => inWorktree("w".repeat(10_000))],
			[
				"quotes in a worktree ID",
				true,
				() => inWorktree('"\\\n'.repeat(3_333)),
			],
			["half a character", true, () => inWorktree("\ud83d")],
			["no time", false, () => at(Number.NaN)],
			["an endless time", false, () => at(Infinity)],
			["a part of a millisecond", false, () => at(START + 0.5)],
			["a time before 1970", false, () => at(-1)],
			["a time as a power of ten", false, () => at(1e21)],
			["a state not known", false, () => ({ ...shown, state: "?" })],
			["no record", false, () => ({ type: "shown", ts: 1n }) as never],
		])("%s", async (_what, isWritten, make) => {
			const dir = folder();
			const store = mustOpen(dir, 100 * MIB);
			store.append(make());
			await store.flush();
			store.stop();
			const text = allText(dir);
			if (!isWritten) {
				expect(text).toBe(`{"type":"dropped","ts":${START},"count":1}\n`);
				return;
			}
			expect(text).not.toContain('"dropped"');

			const [name] = eventFiles(dir) as [string];
			// Whole, and as a crash can leave it.
			for (const left of [text, text.slice(0, -2)]) {
				const [expired, capped, swept] = [folder(), folder(), folder()];
				for (const copy of [expired, capped, swept]) {
					mkdirSync(copy);
					writeFileSync(join(copy, name), left);
				}
				const now = () => START + 9 * DAY;
				await mustOpen(expired, 100 * MIB, { now }).flush();
				await mustOpen(capped, left.length - 1).flush();
				await removeExpiredCaptures(
					{ env: {}, isPackaged: false, defaultDir: swept },
					{ now },
				);
				for (const copy of [expired, capped, swept]) {
					expect(eventFiles(copy)).toEqual([]);
				}
			}
		});
	});

	it("counts a record that is dropped while a count is written", async () => {
		const dir = folder();
		const bad = { type: "shown", ts: START } as unknown as CaptureRecord;
		let late = 3;
		const fs = fsWriting(async (data, real) => {
			if (late-- > 0) store.append(bad);
			await real(data);
		});
		const store: CaptureStore = mustOpen(dir, MIB, { fs });
		store.append(bad);
		await vi.waitFor(() =>
			expect(allText(dir).match(/"count":\d+/g)).toEqual(
				Array(4).fill('"count":1'),
			),
		);
	});

	it("counts a record that finds no room, once there is some", async () => {
		const dir = folder();
		mkdirSync(dir);
		const other = join(dir, "events-mine");
		writeFileSync(other, "m".repeat(2000));
		const store = mustOpen(dir, 1500);
		for (const tag of ["a", "b"]) {
			store.append(record(tag));
			await store.flush();
		}
		store.append(record("huge", 1501));
		await store.flush();
		expect(eventFiles(dir)).toEqual(["events-mine"]);

		rmSync(other);
		store.append(record("after"));
		await store.flush();
		const lines = allText(dir).trimEnd().split("\n");
		expect(lines).toHaveLength(2);
		expect(lines[0]).toContain('"after"');
		expect(JSON.parse(lines[1]!)).toEqual({
			type: "dropped",
			ts: START,
			count: 3,
		});
	});

	it("leaves a file that was replaced after it was looked at", async () => {
		const dir = folder();
		mkdirSync(dir);
		const path = join(dir, "events-2026-03-09.1.jsonl");
		writeFileSync(path, captured());
		let now = START;
		const store = mustOpen(dir, MIB, { now: () => now });
		store.append(record("a"));
		await store.flush();
		writeFileSync(path, "mine now");
		now += 8 * DAY;
		store.append(record("b"));
		await store.flush();
		expect(eventFiles(dir)).toEqual([
			"events-2026-03-09.1.jsonl",
			"events-2026-03-18.1.jsonl",
		]);
	});

	describe("a file put in place of the open one", () => {
		const OPEN = "events-2026-03-10.1.jsonl";

		/** As an editor or a sync tool saves: a new file under the old name. */
		function replace(path: string, text: string): void {
			writeFileSync(`${path}.new`, text);
			renameSync(`${path}.new`, path);
		}

		async function opened(
			maxBytes: number,
			deps: Parameters<typeof mustOpen>[2] = {},
		) {
			const dir = folder();
			const store = mustOpen(dir, maxBytes, deps);
			store.append(record("first"));
			await store.flush();
			expect(eventFiles(dir)).toEqual([OPEN]);
			return { dir, store, path: join(dir, OPEN) };
		}

		it("stays when the cap is reached", async () => {
			const { dir, store, path } = await opened(1024);
			replace(path, "m".repeat(1024));
			store.append(record("second"));
			await store.flush();
			expect(readFileSync(path, "utf8")).toBe("m".repeat(1024));
			expect(eventFiles(dir)).toEqual([OPEN]);
		});

		it("stays past its time", async () => {
			let now = START;
			const { store, path } = await opened(MIB, { now: () => now });
			replace(path, "mine");
			now += 8 * DAY;
			store.append(record("second"));
			await store.flush();
			expect(readFileSync(path, "utf8")).toBe("mine");
		});

		it.each([
			["someone else's", "mine"],
			["another run's", captured()],
		])("gets no record and loses none: %s", async (_, text) => {
			const { dir, store, path } = await opened(MIB);
			replace(path, text);
			store.append(record("second"));
			store.append(record("third"));
			await store.flush();
			expect(readFileSync(path, "utf8")).toBe(text);
			const next = readFileSync(join(dir, "events-2026-03-10.2.jsonl"), "utf8");
			expect(next).toContain('"second"');
			expect(next).toContain('"third"');
		});

		it("gets no record when it was written over in place", async () => {
			const { dir, store, path } = await opened(MIB);
			writeFileSync(path, "m".repeat(statSync(path).size));
			store.append(record("second"));
			await store.flush();
			expect(readFileSync(path, "utf8")).toMatch(/^m+$/);
			expect(
				readFileSync(join(dir, "events-2026-03-10.2.jsonl"), "utf8"),
			).toContain('"second"');
		});

		it("leaves the store a file it can still remove", async () => {
			const { dir, store, path } = await opened(1024);
			replace(path, "m".repeat(500));
			for (let i = 0; i < 20; i++) store.append(record(`r${i}`, 200));
			await store.flush();
			expect(readFileSync(path, "utf8")).toBe("m".repeat(500));
			expect(folderBytes(dir)).toBeLessThanOrEqual(1024);
			expect(allText(dir)).toContain('"r19"');
			expect(allText(dir)).not.toContain('"r0"');
		});

		it.each([
			["the cap", 1024, 0],
			["its age", MIB, 8 * DAY],
		])(
			"stays if it came just before the removal for %s",
			async (_, maxBytes, wait) => {
				let now = START;
				let looks = -1;
				const mine = "m".repeat(1000);
				const { dir, store, path } = await opened(maxBytes, {
					now: () => now,
					fs: {
						...realFs,
						lstat: async (at) => {
							const stats = await lstat(at);
							// Between the listing and the removal of what it listed.
							if (looks >= 0 && at === path && looks++ === 0) {
								replace(path, mine);
							}
							return stats;
						},
					},
				});
				now += wait;
				looks = 0;
				store.append(record("second", 950));
				await store.flush();
				expect(readFileSync(path, "utf8")).toBe(mine);
				expect(folderBytes(dir)).toBeLessThanOrEqual(maxBytes);
			},
		);
	});

	it("gives a new file a number that nothing in the folder has", async () => {
		const dir = folder();
		mkdirSync(dir);
		writeFileSync(join(dir, "events-2026-03-10.1.jsonl"), "x");
		symlinkSync(join(dir, "gone"), join(dir, "events-2026-03-10.2.jsonl"));
		mkdirSync(join(dir, "events-2026-03-10.3.jsonl"));
		const warn = vi.fn();
		const store = mustOpen(dir, MIB, { warn });
		store.append(record("a"));
		await store.flush();
		expect(warn).not.toHaveBeenCalled();
		expect(
			readFileSync(join(dir, "events-2026-03-10.4.jsonl"), "utf8"),
		).toContain('"a"');
	});

	describe("whatever else is in the folder", () => {
		const on = (n: number | string, date = "2026-03-10") =>
			`events-${date}.${n}.jsonl`;
		const LAST = Number.MAX_SAFE_INTEGER;

		/**
		 * Writes one record beside the files, says what file it is in, and checks
		 * that the next run removes it in time and nothing but the store's own.
		 */
		async function fileOfOne(
			own: string[],
			foreign: string[],
			now = START,
			fs = realFs,
		): Promise<string | undefined> {
			const dir = folder();
			mkdirSync(dir);
			for (const name of foreign) writeFileSync(join(dir, name), "mine");
			for (const name of own) writeFileSync(join(dir, name), captured());
			const before = readdirSync(dir);
			const warn = vi.fn();
			const store = mustOpen(dir, MIB, { now: () => now, warn, fs });
			store.append(record("a"));
			await store.flush();
			store.stop();
			await store.flush();
			expect(warn).not.toHaveBeenCalled();
			const added = readdirSync(dir).filter(
				(name) => !before.includes(name) && name !== "writer.lock",
			);
			const holding = added.filter((name) =>
				readFileSync(join(dir, name), "utf8").includes('"a"'),
			);
			expect(holding.length).toBeLessThanOrEqual(1);

			const later = mustOpen(dir, MIB, { now: () => now + 9 * DAY });
			await later.flush();
			for (const name of own) expect(existsSync(join(dir, name))).toBe(false);
			for (const name of holding) {
				expect(existsSync(join(dir, name)), name).toBe(false);
			}
			for (const name of foreign) {
				expect(readFileSync(join(dir, name), "utf8"), name).toBe("mine");
			}
			return holding[0];
		}

		// Numbers that a file name can hold and a number cannot, or not as they are.
		it.each([
			"1000000000000000000000",
			"1".repeat(200),
			"9007199254740991",
			"9007199254740992",
			"9007199254740993",
			"007",
			"0",
			"01",
		])("another program's number %s is not counted on from", async (n) => {
			expect(await fileOfOne([], [on(n)])).toBe(on(1));
			expect(await fileOfOne([on(9)], [on(n, "2026-03-09"), on(n)])).toBe(
				on(10),
			);
		});

		it.each<[own: number[], foreign: (number | string)[], next: number]>([
			[[], [1], 2],
			[[], [2], 1],
			[[1], [2, 3], 4],
			[[1, 9], [3], 10],
			[[9], [10, 11, 13], 12],
			[[LAST - 1], [], LAST],
			[[LAST - 2], [LAST - 1], LAST],
		])(
			"beside its own %j and the others %j it takes %i",
			async (own, foreign, next) => {
				const names = await fileOfOne(
					own.map((n) => on(n)),
					foreign.map((n) => on(n)),
				);
				expect(names).toBe(on(next));
			},
		);

		it("steps over a name that is taken in other letters", async () => {
			const name = on(1).toUpperCase();
			const file = await fileOfOne([], [name]);
			// Whether the two are one depends on the disk.
			expect([on(1), on(2)]).toContain(file);
		});

		it.each([0, 1, 2, 5])(
			"steps over %i files that come just before its own",
			async (count) => {
				let left = count;
				const file = await fileOfOne([], [], START, {
					...realFs,
					open: async (path, flags, mode) => {
						if (left-- > 0) writeFileSync(path, "theirs");
						return realFs.open(path, flags, mode);
					},
				});
				expect(file).toBe(on(count + 1));
			},
		);

		it("gives a record up when every name is taken from it", async () => {
			const dir = folder();
			const warn = vi.fn();
			let isTaken = true;
			const store = mustOpen(dir, MIB, {
				warn,
				fs: {
					...realFs,
					open: async (path, flags, mode) => {
						if (isTaken) throw Object.assign(new Error(), { code: "EEXIST" });
						return realFs.open(path, flags, mode);
					},
				},
			});
			store.append(record("a"));
			await store.flush();
			isTaken = false;
			store.append(record("b"));
			await store.flush();
			expect(warn).not.toHaveBeenCalled();
			expect(allText(dir)).toContain('"b"');
			expect(allText(dir)).toContain('"type":"dropped"');
		});

		it.each<[string, string[], number, number]>([
			["its numbers are used up", [on(LAST)], START, START + DAY],
			[
				"the year has five digits",
				[],
				Date.parse("+010000-01-01T12:00:00Z"),
				START,
			],
			["the year is before the first", [], Date.parse("-000001-06-01"), START],
		])("counts a record as dropped when %s", async (_, own, first, second) => {
			const dir = folder();
			mkdirSync(dir);
			for (const name of own) writeFileSync(join(dir, name), captured());
			const warn = vi.fn();
			let now = first;
			const store = mustOpen(dir, MIB, { now: () => now, warn });
			store.append(record("a"));
			await store.flush();
			expect(eventFiles(dir)).toEqual(own);
			now = second;
			store.append(record("b"));
			await store.flush();
			expect(warn).not.toHaveBeenCalled();
			expect(allText(dir)).not.toContain('"a"');
			expect(allText(dir)).toContain('"b"');
			expect(allText(dir)).toContain('"type":"dropped"');
		});

		it.each(["0000-01-01", "0001-01-01", "2024-02-29", "9999-12-01"])(
			"on %s its file can be read back and expires",
			async (day) => {
				const file = await fileOfOne([], [], Date.parse(day));
				expect(file).toBe(on(1, day));
			},
		);

		it("removes its files of a later day than tomorrow", async () => {
			const dir = folder();
			mkdirSync(dir);
			const [tomorrow, later] = [on(1, "2026-03-11"), on(1, "2026-03-12")];
			for (const name of [tomorrow, later, on(2, "9999-12-31")]) {
				writeFileSync(join(dir, name), captured());
			}
			writeFileSync(join(dir, on(3, "9999-12-31")), "mine");
			mustOpen(dir);
			await vi.waitFor(() =>
				expect(eventFiles(dir)).toEqual([tomorrow, on(3, "9999-12-31")]),
			);
		});

		it("goes on in a new file once the clock was set back", async () => {
			const dir = folder();
			let now = START;
			const store = mustOpen(dir, MIB, { now: () => now });
			store.append(record("a"));
			await store.flush();
			now = START + 30 * DAY;
			store.append(record("b"));
			await store.flush();
			expect(eventFiles(dir)).toEqual([on(1, "2026-04-09")]);
			now = START;
			store.append(record("c"));
			await store.flush();
			store.stop();
			mustOpen(dir, MIB, { now: () => START });
			await vi.waitFor(() => expect(eventFiles(dir)).toEqual([on(1)]));
			expect(allText(dir)).toContain('"c"');
		});
	});

	it("goes on beside a file it may not read", async () => {
		const dir = folder();
		mkdirSync(dir);
		const closed = join(dir, "events-2020-01-01.1.jsonl");
		writeFileSync(closed, captured());
		chmodSync(closed, 0o000);
		const warn = vi.fn();
		const store = mustOpen(dir, MIB, { warn });
		store.append(record("a"));
		await store.flush();
		expect(warn).not.toHaveBeenCalled();
		expect(eventFiles(dir)).toEqual([
			"events-2020-01-01.1.jsonl",
			"events-2026-03-10.1.jsonl",
		]);
	});

	it("looks into each file once, not at every write", async () => {
		const dir = folder();
		mkdirSync(dir);
		for (const n of [1, 2, 3]) {
			writeFileSync(
				join(dir, `events-2026-03-09.${n}.jsonl`),
				n === 3 ? "x" : captured(),
			);
		}
		const readStart = vi.fn(realFs.readStart);
		const store = mustOpen(dir, MIB, { fs: { ...realFs, readStart } });
		for (let i = 0; i < 20; i++) store.append(record(`r${i}`));
		await store.flush();
		expect(readStart).toHaveBeenCalledTimes(3);
	});

	it("closes a file whose mode cannot be set", async () => {
		const close = vi.fn(async () => {});
		const fs: CaptureFs = {
			...realFs,
			open: async (path) => ({
				chmod: async () => {
					throw Object.assign(new Error(), { code: "EPERM" });
				},
				writeFile: async () => {},
				stat: () => lstat(path),
				close,
			}),
		};
		const store = mustOpen(folder(), MIB, { fs });
		store.append(record("a"));
		await store.flush();
		expect(close).toHaveBeenCalledTimes(1);
	});

	it("expires old files each hour with nothing appended, until stopped", async () => {
		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
		try {
			const dir = folder();
			let now = START;
			const store = mustOpen(dir, MIB, { now: () => now });
			await store.flush();
			const stale = join(dir, "events-2026-03-10.1.jsonl");
			writeFileSync(stale, captured());
			now += 8 * DAY;
			vi.advanceTimersByTime(60 * 60 * 1000);
			await store.flush();
			expect(existsSync(stale)).toBe(false);
			store.stop();
			expect(vi.getTimerCount()).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it("its hourly timer does not keep the process alive", () => {
		const spy = vi.spyOn(globalThis, "setInterval");
		try {
			mustOpen(folder());
			expect(spy).toHaveBeenCalledTimes(1);
			const timer = spy.mock.results[0]?.value as NodeJS.Timeout;
			expect(timer.hasRef()).toBe(false);
		} finally {
			spy.mockRestore();
		}
	});
});

describe("removeExpiredCaptures", () => {
	const OLD = "events-2026-03-03.1.jsonl";
	const YOUNG = "events-2026-03-04.1.jsonl";
	const OTHERS = [
		"notes.txt",
		"events-2020-01-01.1.jsonl.bak",
		"events-2020-01-01.1.jsonl",
		"events-mine",
	];

	/** A folder an earlier run left, with other people's files beside. */
	function leftovers(): string {
		const dir = folder();
		mkdirSync(dir);
		for (const name of [OLD, YOUNG]) writeFileSync(join(dir, name), captured());
		for (const name of OTHERS) writeFileSync(join(dir, name), "x");
		mkdirSync(join(dir, "events-2020-01-01.2.jsonl"));
		symlinkSync(join(dir, "notes.txt"), join(dir, "events-2020-01-01.3.jsonl"));
		return dir;
	}

	const sweep = (
		dir: string,
		o: {
			isPackaged?: boolean;
			env?: Record<string, string>;
			fs?: CaptureFs;
		} = {},
	) =>
		removeExpiredCaptures(
			{ env: o.env ?? {}, isPackaged: o.isPackaged ?? false, defaultDir: dir },
			{ now: () => START, fs: o.fs },
		);

	const names = (dir: string) => readdirSync(dir).sort();

	it("removes the store's own files of a later day than tomorrow", async () => {
		const dir = leftovers();
		const [tomorrow, later] = [
			"events-2026-03-11.1.jsonl",
			"events-2026-03-12.1.jsonl",
		];
		for (const name of [tomorrow, later]) {
			writeFileSync(join(dir, name), captured());
		}
		writeFileSync(join(dir, "events-2026-03-12.2.jsonl"), "mine");
		const before = names(dir);
		await sweep(dir);
		expect(names(dir)).toEqual(
			before.filter((name) => name !== OLD && name !== later),
		);
	});

	it("removes only the store's own expired files, taking no lock", async () => {
		const dir = leftovers();
		const before = names(dir);
		await sweep(dir);
		expect(names(dir)).toEqual(before.filter((name) => name !== OLD));
	});

	it("leaves a file that came in place of one it had looked into", async () => {
		const dir = leftovers();
		const path = join(dir, OLD);
		await sweep(dir, {
			fs: {
				...realFs,
				readStart: async (at) => {
					const start = await realFs.readStart(at);
					if (at === path) writeFileSync(path, "mine now");
					return start;
				},
			},
		});
		expect(readFileSync(path, "utf8")).toBe("mine now");
	});

	it("sweeps the folder the environment names, not the default one", async () => {
		const chosen = leftovers();
		const other = leftovers();
		await sweep(other, { env: { PHINGOO_ATTENTION_EVAL_DIR: chosen } });
		expect(existsSync(join(chosen, OLD))).toBe(false);
		expect(existsSync(join(other, OLD))).toBe(true);
	});

	it("expires previous captures only in the app folder when packaged and off", async () => {
		const dir = leftovers();
		const other = leftovers();
		await sweep(dir, {
			isPackaged: true,
			env: { PHINGOO_ATTENTION_EVAL_DIR: other },
		});
		expect(existsSync(join(dir, OLD))).toBe(false);
		expect(existsSync(join(other, OLD))).toBe(true);
	});

	it("does nothing in a folder inside Git", async () => {
		const dir = leftovers();
		mkdirSync(join(dir, ".git"));
		await sweep(dir);
		expect(existsSync(join(dir, OLD))).toBe(true);
	});

	it("never creates the folder", async () => {
		const dir = folder();
		await sweep(dir);
		expect(existsSync(dir)).toBe(false);
	});

	it.each(["ENOENT", "EACCES"])(
		"carries on past a file whose removal fails with %s",
		async (code) => {
			const dir = leftovers();
			writeFileSync(join(dir, "events-2026-03-02.1.jsonl"), captured());
			const fs: CaptureFs = {
				...realFs,
				unlink: async (path) => {
					if (path.includes("03-02")) {
						throw Object.assign(new Error(), { code });
					}
					return realFs.unlink(path);
				},
			};
			await expect(sweep(dir, { fs })).resolves.toBeUndefined();
			expect(existsSync(join(dir, OLD))).toBe(false);
		},
	);
});
