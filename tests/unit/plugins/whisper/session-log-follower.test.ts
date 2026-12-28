import { execFileSync } from "node:child_process";
import {
	appendFileSync,
	chmodSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
	truncateSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import * as fsPromises from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	followSessionLog,
	resolveSessionLog,
	type LogFollower,
} from "../../../../services/plugins/whisper/auto-runs/session-log-follower";

type Fs = NonNullable<Parameters<typeof followSessionLog>[0]["fs"]>;
type Chunk = { kind: "reset" | "append"; bytes: Buffer };

const TAIL = 262_144;
const posix = process.platform !== "win32";
const asNobody = posix && process.getuid?.() !== 0;

let base: string;
let root: string;
let outside: string;
let log: string;
const followers: LogFollower[] = [];

beforeEach(() => {
	base = mkdtempSync(join(tmpdir(), "sl-"));
	root = join(base, "root");
	outside = join(base, "outside");
	mkdirSync(join(root, "run"), { recursive: true });
	mkdirSync(outside);
	log = join(root, "run", "a.log");
	writeFileSync(join(outside, "secret.log"), "SECRET");
});

afterEach(() => {
	for (const follower of followers.splice(0)) follower.stop();
	rmSync(base, { recursive: true, force: true });
});

const pause = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));

function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}

/** The real fs, with every open and read recorded and open to being held. */
function spyFs(
	hooks: {
		realpath?: (path: string) => Promise<string>;
		beforeOpen?: () => Promise<void>;
		beforeRead?: () => Promise<void>;
	} = {},
) {
	const seen = { opens: 0, closes: 0, reads: 0, realpaths: 0 };
	const fs = {
		realpath: async (path: string) => {
			seen.realpaths++;
			return hooks.realpath ? hooks.realpath(path) : fsPromises.realpath(path);
		},
		open: async (path: string, flags: number) => {
			seen.opens++;
			await hooks.beforeOpen?.();
			const handle = await fsPromises.open(path, flags);
			return {
				stat: () => handle.stat(),
				read: async (
					buffer: Uint8Array,
					offset: number,
					length: number,
					position: number,
				) => {
					seen.reads++;
					await hooks.beforeRead?.();
					return handle.read(buffer, offset, length, position);
				},
				close: async () => {
					seen.closes++;
					await handle.close();
				},
			};
		},
	} as unknown as Fs;
	return { fs, seen };
}

function follow(
	over: Partial<Parameters<typeof followSessionLog>[0]> = {},
	react?: () => void,
) {
	const chunks: Chunk[] = [];
	const onLost = vi.fn();
	const follower = followSessionLog({
		sessionLog: log,
		stateRoot: root,
		intervalMs: 5,
		onBytes: (kind, bytes) => {
			chunks.push({ kind, bytes: Buffer.from(bytes) });
			react?.();
		},
		onLost,
		...over,
	});
	followers.push(follower);
	const text = () => chunks.map((c) => `${c.kind}:${c.bytes.toString()}`);
	return { follower, chunks, onLost, text };
}

const until = (check: () => void) =>
	vi.waitFor(check, { timeout: 2_000, interval: 5 });

/** Bytes whose value depends on their position, so a skipped piece shows. */
const patterned = (length: number, from = 0) =>
	Buffer.from(Array.from({ length }, (_, i) => (i + from) % 251));

function replaceWithLink(path: string, target: string) {
	symlinkSync(target, `${path}.next`);
	renameSync(`${path}.next`, path);
}

describe("resolveSessionLog", () => {
	it("a log outside the root, or through a link out of it, is never opened", async () => {
		mkdirSync(`${root}-evil`);
		writeFileSync(join(`${root}-evil`, "x.log"), "no");
		symlinkSync(join(outside, "secret.log"), join(root, "link"));
		symlinkSync(outside, join(root, "folder"));
		for (const path of [
			join(`${root}-evil`, "x.log"),
			join(root, "link"),
			join(root, "folder", "secret.log"),
			join(root, "run", "..", "..", "outside", "secret.log"),
			join(root, "missing.log"),
			join(outside, "secret.log"),
			root,
			"",
			"root/run/a.log",
		])
			await expect(resolveSessionLog(path, root)).resolves.toBeNull();
		await expect(
			resolveSessionLog(join(outside, "secret.log"), join(base, "no-root")),
		).resolves.toBeNull();
	});

	it("accepts a log whose root is itself a symbolic link", async () => {
		writeFileSync(log, "x");
		const linked = join(base, "linked");
		symlinkSync(root, linked);
		const real = realpathSync(log);
		await expect(resolveSessionLog(log, linked)).resolves.toBe(real);
		await expect(
			resolveSessionLog(join(linked, "run", "a.log"), root),
		).resolves.toBe(real);
	});
});

describe("followSessionLog", () => {
	it("sends the last 256 KB, then every appended byte", async () => {
		const first = patterned(300_000);
		writeFileSync(log, first);
		const { chunks } = follow();
		await until(() => expect(chunks).toHaveLength(1));
		expect(chunks[0].kind).toBe("reset");
		expect(chunks[0].bytes.equals(first.subarray(-TAIL))).toBe(true);

		const more = patterned(600_000, 7);
		appendFileSync(log, more);
		const appended = () =>
			Buffer.concat(chunks.slice(1).map((chunk) => chunk.bytes));
		await until(() => expect(appended()).toHaveLength(more.length));
		expect(appended().equals(more)).toBe(true);
		for (const chunk of chunks.slice(1)) {
			expect(chunk.kind).toBe("append");
			expect(chunk.bytes.length).toBeLessThanOrEqual(TAIL);
		}
		await pause();
		expect(appended()).toHaveLength(more.length);
	});

	it("sends an empty reset for an empty file", async () => {
		writeFileSync(log, "");
		const { text } = follow();
		await until(() => expect(text()).toEqual(["reset:"]));
		await pause();
		expect(text()).toEqual(["reset:"]);
		appendFileSync(log, "hi");
		await until(() => expect(text()).toEqual(["reset:", "append:hi"]));
	});

	it("starts over when the file shrinks or is replaced", async () => {
		writeFileSync(log, "0123456789abcdef");
		const { text, onLost } = follow();
		await until(() => expect(text()).toEqual(["reset:0123456789abcdef"]));
		truncateSync(log, 10);
		await until(() => expect(text().at(-1)).toBe("reset:0123456789"));
		writeFileSync(`${log}.next`, "a longer file than the one before");
		renameSync(`${log}.next`, log);
		await until(() =>
			expect(text().at(-1)).toBe("reset:a longer file than the one before"),
		);
		expect(text()).toHaveLength(3);
		expect(onLost).not.toHaveBeenCalled();
	});

	it.each([
		[
			"the file becomes a link out of the root",
			() => replaceWithLink(log, join(outside, "secret.log")),
		],
		[
			"a parent folder becomes a link out of the root",
			() => {
				writeFileSync(join(outside, "a.log"), "SECRET AS WELL, AND LONGER");
				renameSync(join(root, "run"), join(base, "moved"));
				symlinkSync(outside, join(root, "run"));
			},
		],
		["the file is deleted", () => unlinkSync(log)],
	])(
		"a log replaced while it is followed is checked again before it is read: %s",
		async (_name, replace) => {
			writeFileSync(log, "mine");
			const { fs, seen } = spyFs();
			const { text, onLost } = follow({ fs });
			await until(() => expect(text()).toEqual(["reset:mine"]));
			replace();
			await until(() => expect(onLost).toHaveBeenCalled());
			const opens = seen.opens;
			await pause();
			expect(seen.opens).toBe(opens);
			expect(seen.closes).toBe(opens);
			expect(onLost).toHaveBeenCalledTimes(1);
			expect(text()).toEqual(["reset:mine"]);
		},
	);

	it("a path that changes between the check and the open is not read", async () => {
		writeFileSync(log, "mine");
		let asked = 0;
		const { fs, seen } = spyFs({
			realpath: async (path) => {
				if (path !== log) return fsPromises.realpath(path);
				asked++;
				return asked === 1
					? fsPromises.realpath(path)
					: fsPromises.realpath(join(outside, "secret.log"));
			},
		});
		const { chunks, onLost } = follow({ fs });
		await until(() => expect(onLost).toHaveBeenCalledTimes(1));
		await pause();
		expect(seen).toMatchObject({ opens: 1, closes: 1, reads: 0 });
		expect(chunks).toEqual([]);
	});

	it("does not read a handle that is not the file the path names", async () => {
		writeFileSync(log, "mine");
		let swapped = true;
		const { fs, seen } = spyFs();
		const open = fs.open;
		// The first open lands outside, as when a parent is swapped and put back.
		fs.open = (path, flags) => {
			const target = swapped ? join(outside, "secret.log") : path;
			swapped = false;
			return open(target, flags);
		};
		const { text, onLost } = follow({ fs });
		await until(() => expect(text()).toEqual(["reset:mine"]));
		expect(seen.reads).toBe(1);
		expect(onLost).not.toHaveBeenCalled();
	});

	it("stop ends all file access, also in the middle of a read", async () => {
		writeFileSync(log, patterned(600_000));
		const held = deferred();
		const { fs, seen } = spyFs({ beforeRead: () => held.promise });
		const { follower, chunks, onLost } = follow({ fs, tailBytes: 600_000 });
		await until(() => expect(seen.reads).toBe(1));
		follower.stop();
		held.resolve();
		await pause();
		expect(seen).toMatchObject({ opens: 1, closes: 1, reads: 1 });
		expect(chunks).toEqual([]);
		expect(onLost).not.toHaveBeenCalled();
	});

	it("stop during an open closes the handle unread", async () => {
		writeFileSync(log, "mine");
		const held = deferred();
		const { fs, seen } = spyFs({ beforeOpen: () => held.promise });
		const { follower, chunks } = follow({ fs });
		await until(() => expect(seen.opens).toBe(1));
		const realpaths = seen.realpaths;
		follower.stop();
		held.resolve();
		await pause();
		expect(seen).toMatchObject({ closes: 1, reads: 0, realpaths });
		expect(chunks).toEqual([]);
	});

	it.each([
		["a log that is there", ""],
		["a log that is gone", ".gone"],
	])(
		"stop during a path check opens nothing and reports nothing: %s",
		async (_name, suffix) => {
			writeFileSync(log, "mine");
			const held = deferred();
			const { fs, seen } = spyFs({
				realpath: async (path) => {
					await held.promise;
					return fsPromises.realpath(path);
				},
			});
			const { follower, onLost } = follow({ fs, sessionLog: log + suffix });
			follower.stop();
			held.resolve();
			await pause();
			expect(seen.opens).toBe(0);
			expect(onLost).not.toHaveBeenCalled();
		},
	);

	it("reads no further piece once stopped by the receiver of one", async () => {
		writeFileSync(log, patterned(600_000));
		const { fs, seen } = spyFs();
		const made = follow({ fs, tailBytes: 600_000 }, () => made.follower.stop());
		await until(() => expect(made.chunks).toHaveLength(1));
		await pause();
		expect(made.chunks).toHaveLength(1);
		expect(seen).toMatchObject({ opens: 1, closes: 1, reads: 1 });
	});

	it("does not start a look while one is running", async () => {
		writeFileSync(log, "mine");
		const held = deferred();
		const { fs, seen } = spyFs({ beforeRead: () => held.promise });
		const { text } = follow({ fs });
		await until(() => expect(seen.reads).toBe(1));
		await pause();
		expect(seen.opens).toBe(1);
		held.resolve();
		await until(() => expect(text()).toEqual(["reset:mine"]));
	});

	it("looks again after an error that says nothing about the path", async () => {
		writeFileSync(log, "mine");
		let failures = 2;
		const { fs } = spyFs({
			beforeOpen: async () => {
				if (failures-- > 0)
					throw Object.assign(new Error("too many"), { code: "EMFILE" });
			},
		});
		const { text, onLost } = follow({ fs });
		await until(() => expect(text()).toEqual(["reset:mine"]));
		expect(onLost).not.toHaveBeenCalled();
	});

	it.runIf(asNobody)("a log that cannot be read is lost", async () => {
		writeFileSync(log, "mine");
		chmodSync(log, 0o000);
		const { chunks, onLost } = follow();
		await until(() => expect(onLost).toHaveBeenCalledTimes(1));
		expect(chunks).toEqual([]);
	});

	it("a folder in the log's place is lost", async () => {
		mkdirSync(log);
		const { chunks, onLost } = follow();
		await until(() => expect(onLost).toHaveBeenCalledTimes(1));
		expect(chunks).toEqual([]);
	});

	it.runIf(posix)(
		"a pipe in the log's place is lost, not waited on",
		async () => {
			execFileSync("mkfifo", [log]);
			const { onLost } = follow();
			await until(() => expect(onLost).toHaveBeenCalledTimes(1));
		},
	);
});
