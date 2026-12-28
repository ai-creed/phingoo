import { constants } from "node:fs";
import { type FileHandle, lstat, open, readdir } from "node:fs/promises";
import path from "node:path";
import type { TurnWindow } from "../candidate-tracker.js";
import { parseClaudeTranscript } from "../transcript/claude.js";
import { parseCodexRollout } from "../transcript/codex.js";
import { type ReplyEvidence, selectReply } from "../transcript/select-reply.js";
import {
	asObject,
	jsonLines,
	type TranscriptRecord,
} from "../transcript/types.js";
import { type ConversationRef, isConversationId } from "./resume-form.js";

const MIB = 1024 * 1024;
const TAIL_STEPS = [MIB, 4 * MIB, 16 * MIB];
const NEWLINE = 10;

type Failure = Extract<ReplyEvidence, { kind: "pending" | "unusable" }>;

type Transcript =
	| {
			ok: true;
			records: TranscriptRecord[];
			/** A line was still arriving, so what was read may be cut short. */
			writing: boolean;
	  }
	| { ok: false; failure: Failure };

function failure(kind: Failure["kind"], reason: string): Transcript {
	return { ok: false, failure: { kind, reason } };
}

function isAbsent(error: unknown): boolean {
	const code = asObject(error)?.code;
	return code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP";
}

async function entries(folder: string) {
	try {
		return await readdir(folder, { withFileTypes: true });
	} catch (error) {
		if (isAbsent(error)) return [];
		throw error;
	}
}

// A symlink is neither a directory nor a file to these checks, so the search
// never leaves the provider's folder.
async function claudeFiles(home: string, id: string): Promise<string[]> {
	const root = path.join(home, ".claude", "projects");
	const found = await Promise.all(
		(await entries(root))
			.filter((project) => project.isDirectory())
			.map(async (project) => {
				const file = path.join(root, project.name, `${id}.jsonl`);
				try {
					return (await lstat(file)).isFile() ? file : null;
				} catch (error) {
					if (isAbsent(error)) return null;
					throw error;
				}
			}),
	);
	return found.filter((file) => file !== null);
}

async function codexFiles(folder: string, id: string): Promise<string[]> {
	const found = await Promise.all(
		(await entries(folder)).map(async (entry) => {
			const file = path.join(folder, entry.name);
			if (entry.isDirectory()) return codexFiles(file, id);
			return entry.isFile() && entry.name.endsWith(`-${id}.jsonl`)
				? [file]
				: [];
		}),
	);
	return found.flat();
}

/** The bytes from `from` up to `to`, or fewer if the file has shrunk. */
async function readBytes(
	handle: FileHandle,
	from: number,
	to: number,
): Promise<Buffer> {
	const bytes = Buffer.alloc(to - from);
	let filled = 0;
	while (filled < bytes.length) {
		const { bytesRead } = await handle.read(
			bytes,
			filled,
			bytes.length - filled,
			from + filled,
		);
		if (bytesRead === 0) break;
		filled += bytesRead;
	}
	return bytes.subarray(0, filled);
}

async function firstLine(
	handle: FileHandle,
	size: number,
): Promise<string | null> {
	for (const step of TAIL_STEPS) {
		const bytes = await readBytes(handle, 0, Math.min(step, size));
		const end = bytes.indexOf(NEWLINE);
		if (end >= 0) return bytes.toString("utf8", 0, end + 1);
		if (step >= size) break;
	}
	return null;
}

/** A tail of a rollout does not say whose it is; only its first line does. */
function rolloutOwner(line: string): unknown {
	const record = jsonLines(line)[0];
	return record?.type === "session_meta"
		? asObject(record.payload)?.id
		: undefined;
}

/** Reads back from the end until the tail holds the start of a turn. */
async function readTail(
	handle: FileHandle,
	ref: ConversationRef,
): Promise<Transcript> {
	const { size } = await handle.stat();
	const id = ref.conversationId;
	let head = "";
	if (ref.provider === "codex") {
		const line = await firstLine(handle, size);
		if (line === null && size < MIB) {
			return failure("pending", "no-first-line");
		}
		const owner = line === null ? undefined : rolloutOwner(line);
		if (typeof owner !== "string") {
			return failure("unusable", "unverified-identity");
		}
		if (owner !== id) return failure("unusable", "identity-mismatch");
		head = line as string;
	}

	for (const step of TAIL_STEPS) {
		const from = Math.max(0, size - step);
		// One byte early, so a step that lands on a line start keeps that line.
		let bytes = await readBytes(handle, Math.max(0, from - 1), size);
		const writing = bytes.length > 0 && bytes.at(-1) !== NEWLINE;
		if (from > 0) {
			const end = bytes.indexOf(NEWLINE);
			bytes = bytes.subarray(end < 0 ? bytes.length : end + 1);
		}
		const text = bytes.toString("utf8");

		let records: TranscriptRecord[];
		let verified = true;
		if (ref.provider === "claude") {
			const parsed = parseClaudeTranscript(text, id);
			if (!parsed.ok) return failure("unusable", parsed.reason);
			records = parsed.records;
			verified = parsed.identified === true;
		} else {
			const parsed = parseCodexRollout(from > 0 ? head + text : text, id);
			if (!parsed.ok) return failure("unusable", parsed.reason);
			records = parsed.records;
		}

		const started = records.some((r) => r.kind === "turn-start");
		if (from > 0 && !(started && verified)) continue;
		if (!verified) {
			return text.includes("\n")
				? failure("unusable", "unverified-identity")
				: failure("pending", "no-first-line");
		}
		const grown = (await handle.stat()).size !== size;
		return { ok: true, records, writing: writing || grown };
	}
	return failure("unusable", "no-start-in-tail");
}

/** The one file named after the conversation; nothing else is ever opened. */
async function readTranscript(
	home: string,
	ref: ConversationRef,
): Promise<Transcript> {
	const id = ref.conversationId;
	if (!isConversationId(id)) return failure("unusable", "invalid-id");
	try {
		const files =
			ref.provider === "claude"
				? await claudeFiles(home, id)
				: await codexFiles(path.join(home, ".codex", "sessions"), id);
		const [file, second] = files;
		if (file === undefined) return failure("pending", "not-found");
		if (second !== undefined) return failure("unusable", "ambiguous-file");

		const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
		try {
			return await readTail(handle, ref);
		} finally {
			await handle.close();
		}
	} catch (error) {
		return isAbsent(error)
			? failure("pending", "not-found")
			: failure("unusable", "unreadable");
	}
}

export async function readTurnReply(o: {
	home: string;
	ref: ConversationRef;
	window: TurnWindow;
}): Promise<ReplyEvidence> {
	const transcript = await readTranscript(o.home, o.ref);
	if (!transcript.ok) return transcript.failure;
	const reply = selectReply(transcript.records, o.window);
	return transcript.writing &&
		(reply.kind === "completed" || reply.kind === "failed")
		? { kind: "pending", reason: "writing" }
		: reply;
}

/**
 * Between a transcript noting the call and the app receiving it: both clocks
 * are this machine's, and the call takes well under a second unless the machine
 * is loaded. A call held back longer, say for a permission, stays unmatched.
 */
export const CALL_TOLERANCE_MS = 5_000;

/**
 * The `callId` of a status call in the conversation's current turn with that
 * state, made shortly before `atMs` and later than `after`.
 */
export async function findStatusCall(o: {
	home: string;
	ref: ConversationRef;
	notBefore: number;
	state: string;
	atMs: number;
	after?: number;
	used: ReadonlySet<string>;
}): Promise<string | null> {
	const transcript = await readTranscript(o.home, o.ref);
	if (!transcript.ok) return null;
	const { records } = transcript;
	const start = records.filter((r) => r.kind === "turn-start").at(-1);
	if (!start || start.turnId === null || start.at < o.notBefore) return null;
	const calls = records
		.slice(records.lastIndexOf(start))
		.flatMap((r) =>
			r.kind === "self-report" &&
			r.turnId === start.turnId &&
			r.state === o.state &&
			r.at <= o.atMs &&
			r.at >= o.atMs - CALL_TOLERANCE_MS &&
			r.at > (o.after ?? -Infinity) &&
			!o.used.has(r.callId)
				? [r.callId]
				: [],
		);
	return calls.at(-1) ?? null;
}
