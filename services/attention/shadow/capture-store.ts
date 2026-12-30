import {
	accessSync,
	chmodSync,
	constants,
	existsSync,
	lstatSync,
	mkdirSync,
	statSync,
} from "node:fs";
import { lstat, open, readdir, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import type {
	AttentionProvider,
	AttentionVerdict,
	ScreenFrame,
} from "../types.js";
import {
	byAge,
	type CaptureName,
	captureNameOf,
	FILE_LIMIT,
	isCaptureStart,
	parseCaptureName,
} from "./capture-files.js";
import {
	type AttentionEvalConfig,
	captureFolder,
	type CaptureFolderOptions,
	RETENTION_DAYS,
} from "./config.js";
import { isInsideGitWorktree } from "./outside-git.js";

export type ReportAttribution =
	| {
			kind: "confirmed";
			terminalSessionId: string;
			provider: AttentionProvider;
			conversationId: string;
			generation: number;
			turn: number;
			turnStartedAt: number;
	  }
	| {
			kind: "ambiguous";
			reason:
				| "no-agent"
				| "several-agents"
				| "unpublished-terminal"
				| "unbound"
				| "no-open-turn"
				| "not-in-transcript";
	  };

export type CaptureRecord =
	| ({
			type: "candidate";
			ts: number;
			terminalSessionId: string;
			worktreeId: string;
			provider: AttentionProvider;
	  } & AttentionVerdict)
	| {
			type: "report";
			ts: number;
			worktreeId: string;
			state: string;
			attribution: ReportAttribution;
	  }
	| {
			type: "shown";
			ts: number;
			worktreeId: string;
			state: string;
			source: string;
	  }
	| {
			type: "snapshot";
			ts: number;
			terminalSessionId: string;
			reason: "transition" | "disagreement" | "random";
			frame: ScreenFrame;
	  }
	| {
			type: "gap";
			ts: number;
			terminalSessionId: string;
			kind: "missing-frame" | "late-wake";
			lateMs: number;
	  }
	| { type: "dropped"; ts: number; count: number };

type CaptureFile = {
	chmod(mode: number): Promise<void>;
	writeFile(data: Uint8Array): Promise<void>;
	stat(): Promise<FileStats>;
	close(): Promise<void>;
};

type FileStats = {
	dev: number;
	ino: number;
	size: number;
	mtimeMs: number;
	isFile(): boolean;
};

export type CaptureFs = {
	readdir(path: string): Promise<string[]>;
	lstat(path: string): Promise<FileStats>;
	unlink(path: string): Promise<void>;
	/**
	 * The first line with its line break, or all of a file without one. Empty if
	 * that is longer than a file of the store's.
	 */
	readStart(path: string): Promise<string>;
	open(path: string, flags: "ax", mode: number): Promise<CaptureFile>;
};

const CHUNK_BYTES = 64 * 1024;

const nodeFs: CaptureFs = {
	readdir: (path) => readdir(path),
	lstat: (path) => lstat(path),
	unlink: (path) => unlink(path),
	async readStart(path) {
		// A link or a pipe may have taken the file's place since it was looked at.
		const file = await open(
			path,
			constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
		);
		try {
			const read: Buffer[] = [];
			for (let size = 0; size <= FILE_LIMIT; ) {
				const chunk = Buffer.alloc(CHUNK_BYTES);
				const { bytesRead } = await file.read(chunk, 0, CHUNK_BYTES, size);
				const end = chunk.indexOf("\n");
				read.push(chunk.subarray(0, end < 0 ? bytesRead : end + 1));
				if (end >= 0 || bytesRead === 0) return Buffer.concat(read).toString();
				size += bytesRead;
			}
			return "";
		} finally {
			await file.close();
		}
	},
	open: (path, flags, mode) => open(path, flags, mode),
};

const QUEUE_LIMIT = 1000;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** The same for as long as the file is, whatever its name and content. */
const idOf = (stats: FileStats) => `${stats.dev}:${stats.ino}`;

/** The same for as long as the file and its content are. */
const versionOf = (stats: FileStats) =>
	`${idOf(stats)}:${stats.size}:${stats.mtimeMs}`;

type EventFile = {
	name: string;
	id: string;
	version: string;
	size: number;
	/** Set only for a file the store itself wrote, so only these are removed. */
	own: CaptureName | null;
};

type OwnFile = EventFile & { own: NonNullable<EventFile["own"]> };

/**
 * `null` for a record that could not be told from another program's if a file
 * began with it, whole or cut off by a crash: that file would never be removed.
 */
function toLine(record: CaptureRecord): Buffer | null {
	let text: string;
	try {
		text = `${JSON.stringify(record)}\n`;
	} catch {
		return null;
	}
	const line = Buffer.from(text);
	const isKnown =
		line.length <= FILE_LIMIT &&
		isCaptureStart(text) &&
		isCaptureStart(text.slice(0, -"}\n".length));
	return isKnown ? line : null;
}

function errorCode(error: unknown): string {
	const code = (error as { code?: unknown } | null)?.code;
	return typeof code === "string" ? code : "unknown error";
}

function unlessMissing(error: unknown): void {
	if (errorCode(error) !== "ENOENT") throw error;
}

/**
 * Removes the file at `path` unless it changed or another one took its place.
 * A file cannot be removed by its identity, so nothing may come between this
 * check and the removal. Returns the size of what is left there.
 */
async function removeUnchanged(
	fs: CaptureFs,
	path: string,
	version: string,
): Promise<number> {
	const stats = await fs.lstat(path).catch(unlessMissing);
	if (!stats) return 0;
	if (versionOf(stats) !== version) return stats.isFile() ? stats.size : 0;
	await fs.unlink(path).catch(unlessMissing);
	return 0;
}

/** Also if it is dated later than tomorrow: the clock was wrong, then or now. */
function isExpired(date: string, now: number, retentionDays: number): boolean {
	const age = now - Date.parse(date);
	return age > retentionDays * DAY || age < -DAY;
}

/**
 * Removes what an earlier run left and no store will expire, because capture is
 * now off. It takes no lock: a file that goes under it is no error.
 */
export async function removeExpiredCaptures(
	o: CaptureFolderOptions,
	d: { now?: () => number; fs?: CaptureFs } = {},
): Promise<void> {
	try {
		if (o.isPackaged) return;
		const dir = captureFolder(o);
		if (isInsideGitWorktree(dir)) return;
		const fs = d.fs ?? nodeFs;
		const now = (d.now ?? Date.now)();
		for (const name of await fs.readdir(dir)) {
			const date = parseCaptureName(name)?.date;
			if (!date || !isExpired(date, now, RETENTION_DAYS)) continue;
			try {
				const path = join(dir, name);
				const stats = await fs.lstat(path);
				if (!stats.isFile() || !isCaptureStart(await fs.readStart(path))) {
					continue;
				}
				await removeUnchanged(fs, path, versionOf(stats));
			} catch {
				// The other files are still to be removed.
			}
		}
	} catch {
		// No folder, or one that cannot be read, holds nothing to remove.
	}
}

/** How many names may be taken from the store between a look and its own file. */
const MOST_RACES = 100;

/** The size of the files the store did not write, which it never removes. */
function foreignBytes(files: EventFile[]): number {
	return files.reduce((sum, f) => sum + (f.own ? 0 : f.size), 0);
}

function makePrivateDir(dir: string): void {
	const missing: string[] = [];
	for (let path = dir; !existsSync(path); path = dirname(path)) {
		missing.unshift(path);
	}
	for (const path of missing) {
		try {
			mkdirSync(path, 0o700);
		} catch (error) {
			if (errorCode(error) === "EEXIST") continue;
			throw error;
		}
		// The umask also applies to the mode given to mkdir.
		chmodSync(path, 0o700);
	}
}

/** Holds the folder for this process until closed, or until the process dies. */
function lockFolder(dir: string): Database.Database {
	const path = join(dir, "writer.lock");
	// SQLite would open, or even make, the file that a link leads to.
	if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) {
		throw Object.assign(new Error(), { code: "ELOOP" });
	}
	// Closing any descriptor on this file drops a POSIX lock held by this
	// process, so only SQLite may open it.
	const existed = existsSync(path);
	// SQLite opens such a file read-only, and then several writers get in.
	if (existed) accessSync(path, constants.W_OK);
	const db = new Database(path, { timeout: 0 });
	try {
		// A journal file would take its mode from the umask.
		db.pragma("journal_mode = MEMORY");
		db.exec("BEGIN EXCLUSIVE");
		if (!existed) chmodSync(path, 0o600);
	} catch (error) {
		db.close();
		throw error;
	}
	return db;
}

/** Appends records as JSON lines to a folder of bounded size and age. */
export class CaptureStore {
	/** `null` when another process writes to this folder, or it cannot be used. Never waits. */
	static open(
		c: AttentionEvalConfig,
		d: {
			now?: () => number;
			fs?: CaptureFs;
			warn?: (message: string) => void;
		} = {},
	): CaptureStore | null {
		const warn = (message: string) => {
			try {
				(d.warn ?? console.warn)(message);
			} catch {
				// A warning is not worth losing the caller for.
			}
		};
		try {
			makePrivateDir(c.dir);
			if (!statSync(c.dir).isDirectory()) {
				throw Object.assign(new Error(), { code: "ENOTDIR" });
			}
			accessSync(c.dir, constants.W_OK | constants.X_OK);
			return new CaptureStore(
				c,
				lockFolder(c.dir),
				d.now ?? Date.now,
				d.fs ?? nodeFs,
				warn,
			);
		} catch (error) {
			const code = errorCode(error);
			warn(
				code.startsWith("SQLITE_BUSY")
					? "attention capture is off: another instance is writing to its folder; set PHINGOO_ATTENTION_EVAL_DIR to another folder for this one"
					: `attention capture is off: its folder cannot be used (${code})`,
			);
			return null;
		}
	}

	/** Lines to write, and the callbacks of `flush()` between them. */
	private queue: Array<Buffer | (() => void)> = [];
	private queuedRecords = 0;
	private capApplied = false;
	private readonly hourly: NodeJS.Timeout;
	private dropped = 0;
	private stopped = false;
	private draining = false;
	private writing = false;
	private expiryCheckedAt = -Infinity;
	private current: {
		name: string;
		id: string;
		date: string;
		file: CaptureFile;
	} | null = null;
	private lastNumber = { date: "", n: 0 };
	/** Whose each file is, so that a write does not read them all again. */
	private readonly looked = new Map<
		string,
		{ version: string; own: boolean }
	>();

	private constructor(
		private readonly config: AttentionEvalConfig,
		private lock: Database.Database | null,
		private readonly now: () => number,
		private readonly fs: CaptureFs,
		private readonly warn: (message: string) => void,
	) {
		// An idle store must not keep old files past their time.
		this.hourly = setInterval(() => {
			this.expiryCheckedAt = -Infinity;
			this.schedule();
		}, HOUR);
		this.hourly.unref?.();
		this.schedule();
	}

	append(r: CaptureRecord): void {
		if (this.stopped) return;
		const line = this.queuedRecords < QUEUE_LIMIT ? toLine(r) : null;
		if (line) {
			this.queue.push(line);
			this.queuedRecords++;
		} else {
			this.dropped++;
		}
		this.schedule();
	}

	stop(): void {
		if (this.stopped) return;
		this.stopped = true;
		clearInterval(this.hourly);
		this.queue = this.queue.filter((job) => typeof job === "function");
		this.queuedRecords = 0;
		// A write in flight frees the lock itself, so two writers never overlap.
		if (!this.writing) this.release();
	}

	flush(): Promise<void> {
		if (!this.draining) return Promise.resolve();
		return new Promise((done) => this.queue.push(done));
	}

	private schedule(): void {
		if (this.draining) return;
		this.draining = true;
		setImmediate(() => void this.drain());
	}

	private async drain(): Promise<void> {
		// Also with nothing queued: opening the store expires old files.
		await this.onDisk(async () => {
			await this.expireIfDue();
			await this.applyCapOnce();
		});
		for (;;) {
			const job = this.queue.shift();
			if (typeof job === "object") {
				this.queuedRecords--;
				await this.onDisk(async () => {
					await this.expireIfDue();
					if (!(await this.write(job))) this.dropped++;
				});
				continue;
			}
			// Once before a `flush()` returns, which more drops must not hold up.
			const isWritten = this.dropped > 0 && (await this.writeCount());
			job?.();
			const hasMore = isWritten && this.dropped > 0;
			if (this.queue.length === 0 && !hasMore) break;
		}
		if (this.stopped) this.release();
		this.draining = false;
	}

	/** Returns whether it wrote one; a count that finds no room is kept. */
	private async writeCount(): Promise<boolean> {
		const count = this.dropped;
		const line = toLine({ type: "dropped", ts: this.now(), count });
		let isWritten = false;
		await this.onDisk(async () => {
			isWritten = line !== null && (await this.write(line));
		});
		if (isWritten) this.dropped -= count;
		return isWritten;
	}

	/** The first error ends capture for the run. */
	private async onDisk(work: () => Promise<void>): Promise<void> {
		if (this.stopped) return;
		this.writing = true;
		try {
			await work();
		} catch (error) {
			this.stop();
			this.warn(
				`attention capture stopped after a disk error (${errorCode(error)})`,
			);
		} finally {
			this.writing = false;
		}
	}

	private release(): void {
		void this.closeCurrent().catch(() => {});
		this.lock?.close();
		this.lock = null;
	}

	private async closeCurrent(): Promise<void> {
		const current = this.current;
		this.current = null;
		await current?.file.close();
	}

	private async listFiles(): Promise<EventFile[]> {
		const files: EventFile[] = [];
		for (const name of await this.fs.readdir(this.config.dir)) {
			if (!name.startsWith("events-")) continue;
			const stats = await this.fs
				.lstat(join(this.config.dir, name))
				.catch(unlessMissing);
			if (!stats) continue;
			const isFile = stats.isFile();
			const named = isFile ? parseCaptureName(name) : null;
			const version = versionOf(stats);
			const own = named && (await this.isOwn(name, version)) ? named : null;
			const size = isFile ? stats.size : 0;
			files.push({ name, id: idOf(stats), version, size, own });
		}
		return files;
	}

	private async isOwn(name: string, version: string): Promise<boolean> {
		const known = this.looked.get(name);
		if (known?.version === version) return known.own;
		const start = await this.fs
			.readStart(join(this.config.dir, name))
			.catch(() => null);
		// Not known to be the store's, and it may be readable next time.
		if (start === null) return false;
		const own = isCaptureStart(start);
		this.looked.set(name, { version, own });
		return own;
	}

	/** Oldest first. */
	private ownFiles(files: EventFile[]): OwnFile[] {
		return files
			.filter((f): f is OwnFile => f.own !== null)
			.sort((a, b) => byAge(a.own, b.own));
	}

	/** Returns the size of what is left under the name. */
	private async remove(file: OwnFile): Promise<number> {
		if (this.current?.id === file.id) await this.closeCurrent();
		this.looked.delete(file.name);
		const path = join(this.config.dir, file.name);
		return removeUnchanged(this.fs, path, file.version);
	}

	private async expireIfDue(): Promise<void> {
		const now = this.now();
		if (now - this.expiryCheckedAt < HOUR) return;
		this.expiryCheckedAt = now;
		for (const file of this.ownFiles(await this.listFiles())) {
			if (this.stopped) return;
			if (isExpired(file.own.date, now, this.config.retentionDays)) {
				await this.remove(file);
			}
		}
	}

	/** The cap may be lower than the one the folder was filled under. */
	private async applyCapOnce(): Promise<void> {
		if (this.capApplied) return;
		this.capApplied = true;
		const files = await this.listFiles();
		// Nothing can be written beside them, so removing own files gains nothing.
		if (foreignBytes(files) > this.config.maxBytes) return;
		await this.evict(files, this.config.maxBytes);
	}

	/**
	 * Removes the oldest own files until the folder holds at most `limit`.
	 * Returns whether it does.
	 */
	private async evict(files: EventFile[], limit: number): Promise<boolean> {
		let total = files.reduce((sum, f) => sum + f.size, 0);
		for (const file of this.ownFiles(files)) {
			if (total <= limit || this.stopped) break;
			total += (await this.remove(file)) - file.size;
		}
		return total <= limit;
	}

	/** Returns whether there was room for it. */
	private async write(line: Buffer): Promise<boolean> {
		const cap = this.config.maxBytes;
		if (line.length > cap) return false;
		const files = await this.listFiles();
		const date = new Date(this.now()).toISOString().slice(0, 10);
		const written = files.find(
			(f) => f.own && f.name === this.current?.name && f.id === this.current.id,
		);
		const fileLimit = Math.min(FILE_LIMIT, Math.floor(cap / 4));
		if (
			!written ||
			this.current?.date !== date ||
			(written.size > 0 && written.size + line.length > fileLimit)
		) {
			await this.closeCurrent();
		}

		// `stop()` may have come during any of the waits above and below.
		if (this.stopped || foreignBytes(files) + line.length > cap) return false;
		if (!(await this.evict(files, cap - line.length)) || this.stopped)
			return false;
		this.current ??= await this.createFile(date, files);
		if (this.stopped || !this.current) return false;
		const { name, file } = this.current;
		await file.writeFile(line);
		const version = versionOf(await file.stat());
		this.looked.set(name, { version, own: true });
		return true;
	}

	/** `null` if every name is taken, or none is left that can be read back. */
	private async createFile(date: string, existing: EventFile[]) {
		let n = this.lastNumber.date === date ? this.lastNumber.n : 0;
		for (const f of this.ownFiles(existing)) {
			if (f.own.date === date) n = Math.max(n, f.own.n);
		}
		// Of what is not the store's only the name counts, as one that is taken.
		for (let i = 0; i <= existing.length + MOST_RACES; i++) {
			const name = captureNameOf({ date, n: ++n });
			if (!name) return null;
			const file = await this.openNew(name);
			if (!file) continue;
			this.lastNumber = { date, n };
			try {
				await file.chmod(0o600);
				return { name, id: idOf(await file.stat()), date, file };
			} catch (error) {
				await file.close().catch(() => {});
				throw error;
			}
		}
		return null;
	}

	private async openNew(name: string) {
		try {
			return await this.fs.open(join(this.config.dir, name), "ax", 0o600);
		} catch (error) {
			if (errorCode(error) === "EEXIST") return null;
			throw error;
		}
	}
}
