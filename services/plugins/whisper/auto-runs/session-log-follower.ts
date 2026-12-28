import { constants } from "node:fs";
import * as fsPromises from "node:fs/promises";
import { isAbsolute, relative } from "node:path";

const TAIL_BYTES = 262_144;
const PIECE_BYTES = 262_144;
const INTERVAL_MS = 500;
// NOFOLLOW: the path was resolved, so a link there now is a replacement.
// NONBLOCK: opening a pipe put in the log's place would otherwise never return.
const OPEN_FLAGS =
	constants.O_RDONLY |
	(constants.O_NOFOLLOW ?? 0) |
	(constants.O_NONBLOCK ?? 0);
/** Errors of a loaded machine, which say nothing about the path. */
const PASSING_ERRORS = new Set([
	"EAGAIN",
	"EBUSY",
	"EINTR",
	"EMFILE",
	"ENFILE",
	"ENOMEM",
]);

type Fs = Pick<typeof fsPromises, "open" | "realpath">;

/** The log's real path when it lies inside the real root, else null. */
export async function resolveSessionLog(
	sessionLog: string,
	stateRoot: string,
	fs: Pick<Fs, "realpath"> = fsPromises,
): Promise<string | null> {
	if (!isAbsolute(sessionLog)) return null;
	try {
		// Asked together, so that nothing is asked after a caller stops waiting.
		const [root, file] = await Promise.all([
			fs.realpath(stateRoot),
			fs.realpath(sessionLog),
		]);
		const inside = relative(root, file);
		if (inside === "" || isAbsolute(inside) || inside.startsWith(".."))
			return null;
		return file;
	} catch {
		return null;
	}
}

export type LogFollower = { stop(): void };

export function followSessionLog(options: {
	sessionLog: string; // as `show` gave it; resolved and checked anew at every look
	stateRoot: string;
	onBytes: (kind: "reset" | "append", bytes: Uint8Array) => void;
	/** The path no longer resolves to a file inside the root. The follower has stopped by itself. */
	onLost: () => void;
	tailBytes?: number;
	intervalMs?: number;
	fs?: Fs;
}): LogFollower {
	const { sessionLog, stateRoot, onBytes, onLost } = options;
	const fs = options.fs ?? fsPromises;
	const tailBytes = options.tailBytes ?? TAIL_BYTES;
	const intervalMs = options.intervalMs ?? INTERVAL_MS;

	let stopped = false;
	let timer: NodeJS.Timeout | undefined;
	let sent: { dev: number; ino: number; end: number } | null = null;

	function stop(): void {
		stopped = true;
		clearTimeout(timer);
	}

	function lose(): void {
		if (stopped) return;
		stop();
		onLost();
	}

	async function send(
		handle: fsPromises.FileHandle,
		file: { dev: number; ino: number; size: number },
	): Promise<void> {
		const { dev, ino, size } = file;
		const startOver =
			sent === null || sent.dev !== dev || sent.ino !== ino || size < sent.end;
		let kind: "reset" | "append" = startOver ? "reset" : "append";
		let from = startOver ? Math.max(0, size - tailBytes) : sent!.end;
		if (startOver && size === 0) {
			sent = { dev, ino, end: 0 };
			onBytes("reset", new Uint8Array(0));
			return;
		}
		// Up to the size seen now: a busy writer must not keep one look going.
		while (from < size && !stopped) {
			const piece = new Uint8Array(Math.min(PIECE_BYTES, size - from));
			const { bytesRead } = await handle.read(piece, 0, piece.length, from);
			if (stopped || bytesRead === 0) return;
			from += bytesRead;
			sent = { dev, ino, end: from };
			onBytes(kind, piece.subarray(0, bytesRead));
			kind = "append";
		}
	}

	async function look(): Promise<void> {
		const path = await resolveSessionLog(sessionLog, stateRoot, fs);
		if (stopped) return;
		if (path === null) return lose();
		const handle = await fs.open(path, OPEN_FLAGS);
		try {
			if (stopped) return;
			const opened = await handle.stat();
			if (stopped) return;
			// A folder above the file may have been swapped since the check.
			const again = await resolveSessionLog(sessionLog, stateRoot, fs);
			if (stopped) return;
			if (again === null || !opened.isFile()) return lose();
			const named = await fsPromises.lstat(again);
			if (stopped) return;
			// Another file has taken the name; the next look takes it from there.
			if (named.dev !== opened.dev || named.ino !== opened.ino) return;
			await send(handle, opened);
		} finally {
			await handle.close().catch(() => {});
		}
	}

	async function run(): Promise<void> {
		try {
			await look();
		} catch (e) {
			const code = (e as NodeJS.ErrnoException).code;
			if (code === undefined || !PASSING_ERRORS.has(code)) lose();
		}
		// Set only now, so that a slow look is never overlapped by the next.
		if (!stopped) timer = setTimeout(() => void run(), intervalMs);
	}

	void run();
	return { stop };
}
