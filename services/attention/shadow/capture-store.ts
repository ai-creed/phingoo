import {
	accessSync,
	chmodSync,
	constants,
	existsSync,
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
import type { AttentionEvalConfig } from "./config.js";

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
	close(): Promise<void>;
};

export type CaptureFs = {
	readdir(path: string): Promise<string[]>;
	lstat(path: string): Promise<{ size: number; isFile(): boolean }>;
	unlink(path: string): Promise<void>;
	open(path: string, flags: "ax", mode: number): Promise<CaptureFile>;
};

const nodeFs: CaptureFs = {
	readdir: (path) => readdir(path),
	lstat: (path) => lstat(path),
	unlink: (path) => unlink(path),
	open: (path, flags, mode) => open(path, flags, mode),
};

const FILE_NAME = /^events-(\d{4}-\d{2}-\d{2})\.(\d+)\.jsonl$/;
const FILE_LIMIT = 5 * 1024 * 1024;
const QUEUE_LIMIT = 1000;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

type EventFile = {
	name: string;
	size: number;
	/** Set only for a name the store itself gives, so only these are removed. */
	own: { date: string; n: number } | null;
};

type OwnFile = EventFile & { own: NonNullable<EventFile["own"]> };

function errorCode(error: unknown): string {
	const code = (error as { code?: unknown } | null)?.code;
	return typeof code === "string" ? code : "unknown error";
}

function unlessMissing(error: unknown): void {
	if (errorCode(error) !== "ENOENT") throw error;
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
	// Closing any descriptor on this file drops a POSIX lock held by this
	// process, so only SQLite may open it.
	const existed = existsSync(path);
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
		const warn = d.warn ?? console.warn;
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
	private dropped = 0;
	private stopped = false;
	private draining = false;
	private writing = false;
	private expiryCheckedAt = -Infinity;
	private current: { name: string; date: string; file: CaptureFile } | null =
		null;
	private lastNumber = { date: "", n: 0 };

	private constructor(
		private readonly config: AttentionEvalConfig,
		private lock: Database.Database | null,
		private readonly now: () => number,
		private readonly fs: CaptureFs,
		private readonly warn: (message: string) => void,
	) {
		this.schedule();
	}

	append(r: CaptureRecord): void {
		if (this.stopped) return;
		if (this.queuedRecords >= QUEUE_LIMIT) {
			this.dropped++;
			return;
		}
		try {
			this.enqueue(r);
		} catch {
			return;
		}
		this.schedule();
	}

	stop(): void {
		if (this.stopped) return;
		this.stopped = true;
		this.queue = this.queue.filter((job) => typeof job === "function");
		this.queuedRecords = 0;
		// A write in flight frees the lock itself, so two writers never overlap.
		if (!this.writing) this.release();
	}

	flush(): Promise<void> {
		if (!this.draining) return Promise.resolve();
		return new Promise((done) => this.queue.push(done));
	}

	private enqueue(r: CaptureRecord): void {
		const line = Buffer.from(`${JSON.stringify(r)}\n`);
		// Ahead of trailing callbacks, so a waiting `flush()` covers the count of what was dropped.
		let at = this.queue.length;
		while (typeof this.queue[at - 1] === "function") at--;
		this.queue.splice(at, 0, line);
		this.queuedRecords++;
	}

	private schedule(): void {
		if (this.draining) return;
		this.draining = true;
		setImmediate(() => void this.drain());
	}

	private async drain(): Promise<void> {
		// Also with nothing queued: opening the store expires old files.
		await this.onDisk(() => this.expireIfDue());
		while (this.queue.length > 0) {
			const job = this.queue.shift()!;
			if (typeof job === "function") {
				job();
				continue;
			}
			this.queuedRecords--;
			if (this.dropped > 0) {
				this.enqueue({ type: "dropped", ts: this.now(), count: this.dropped });
				this.dropped = 0;
			}
			await this.onDisk(async () => {
				await this.expireIfDue();
				await this.write(job);
			});
		}
		if (this.stopped) this.release();
		this.draining = false;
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
		}
		this.writing = false;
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
			if (!stats?.isFile()) continue;
			const match = FILE_NAME.exec(name);
			files.push({
				name,
				size: stats.size,
				own: match && { date: match[1]!, n: Number(match[2]) },
			});
		}
		return files;
	}

	/** Oldest first. */
	private ownFiles(files: EventFile[]): OwnFile[] {
		return files
			.filter((f): f is OwnFile => f.own !== null)
			.sort(
				(a, b) => a.own.date.localeCompare(b.own.date) || a.own.n - b.own.n,
			);
	}

	private async remove(name: string): Promise<void> {
		if (this.current?.name === name) await this.closeCurrent();
		await this.fs.unlink(join(this.config.dir, name)).catch(unlessMissing);
	}

	private async expireIfDue(): Promise<void> {
		const now = this.now();
		if (now - this.expiryCheckedAt < HOUR) return;
		this.expiryCheckedAt = now;
		const keep = this.config.retentionDays * DAY;
		for (const file of this.ownFiles(await this.listFiles())) {
			if (now - Date.parse(file.own.date) > keep) await this.remove(file.name);
		}
	}

	private async write(line: Buffer): Promise<void> {
		const cap = this.config.maxBytes;
		if (line.length > cap) return;
		const files = await this.listFiles();
		const own = this.ownFiles(files);
		const date = new Date(this.now()).toISOString().slice(0, 10);
		const written = own.find((f) => f.name === this.current?.name);
		const fileLimit = Math.min(FILE_LIMIT, Math.floor(cap / 4));
		if (
			!written ||
			this.current?.date !== date ||
			(written.size > 0 && written.size + line.length > fileLimit)
		) {
			await this.closeCurrent();
		}

		let total = files.reduce((sum, f) => sum + f.size, 0);
		const kept = total - own.reduce((sum, f) => sum + f.size, 0);
		if (kept + line.length > cap) return;
		for (const file of own) {
			if (total + line.length <= cap) break;
			await this.remove(file.name);
			total -= file.size;
		}

		this.current ??= await this.createFile(date, own);
		await this.current.file.writeFile(line);
	}

	private async createFile(date: string, existing: OwnFile[]) {
		let n = this.lastNumber.date === date ? this.lastNumber.n : 0;
		for (const f of existing) {
			if (f.own.date === date) n = Math.max(n, f.own.n);
		}
		n++;
		const name = `events-${date}.${n}.jsonl`;
		const file = await this.fs.open(join(this.config.dir, name), "ax", 0o600);
		this.lastNumber = { date, n };
		await file.chmod(0o600);
		return { name, date, file };
	}
}
