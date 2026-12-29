// Scores the reply rules on saved conversations, taking the agent's own status
// reports, and model labels where they were made, as provisional labels. The
// text has no screen and no timing, so only what a finished reply asks of the
// user can be tested.
//
// Nothing here may print reply text, except the Claude excerpts that
// `historyErrors` is asked for. `historyLabel` sends blinded Claude excerpts to
// Claude.
import { createHash } from "node:crypto";
import { type Dirent, existsSync } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";

import { isConversationId } from "../../../services/attention/conversation/resume-form.js";
import {
	classifyReply,
	INTENT_RULES_VERSION,
} from "../../../services/attention/intent/classify-reply.js";
import { isInsideGitWorktree } from "../../../services/attention/shadow/outside-git.js";
import { parseClaudeTranscript } from "../../../services/attention/transcript/claude.js";
import { parseCodexRollout } from "../../../services/attention/transcript/codex.js";
import { selectReply } from "../../../services/attention/transcript/select-reply.js";
import {
	asObject,
	asString,
	jsonLines,
	type TranscriptRecord,
} from "../../../services/attention/transcript/types.js";
import type { AttentionProvider } from "../../../services/attention/types.js";
import { blindExcerpt, REFUSAL_CAUSES, type RefusalCause } from "./blind.js";
import { sourceRevision } from "./evaluate.js";
import {
	type CachedLabel,
	readCache,
	readFailures,
	writeFailures,
	writeLabel,
} from "./label-cache.js";
import {
	type FailureDetail,
	labelExample,
	RUBRIC_VERSION,
	type SpawnFn,
} from "./labeller.js";
import type { PredictedEntry } from "./replay.js";
import {
	writeReport,
	PROVIDERS,
	type ReportInput,
	type ReportRow,
} from "./report.js";
import {
	type Capability,
	type ReferenceEvent,
	scoreCapability,
} from "./score.js";
import { createSplit, readSplit, shuffled, type Split } from "./split.js";

export type HistoricalExample = {
	caseId: string;
	provider: AttentionProvider;
	conversationId: string;
	turn: number;
	request: string;
	reply: string;
	cliVersion: string;
	selfReport: "active" | "waiting" | "ready" | "failed" | null;
};

/** A few transcripts run to hundreds of megabytes; those are left out. */
export const MAX_TRANSCRIPT_BYTES = 64 * 1024 * 1024;
const PARALLEL = 8;
const TERMINAL_ORIGINATORS = new Set(["codex-tui", "codex_cli_rs"]);
const STATES = ["active", "waiting", "ready", "failed"] as const;

type LeftOut = Record<string, number>;

function count(leftOut: LeftOut, reason: string, n = 1): void {
	leftOut[reason] = (leftOut[reason] ?? 0) + n;
}

type SourceFile = {
	path: string;
	size: number;
	mtimeMs: number;
	birthtimeMs: number;
};
type Listing = {
	/** The files named after each conversation ID. */
	files: Map<string, SourceFile[]>;
	/** IDs with a file that was listed and could not be looked at. */
	lostFiles: string[];
	lostFolders: number;
};

/** Null for a folder that is there and cannot be read. */
async function entriesOf(folder: string): Promise<Dirent[] | null> {
	try {
		return await readdir(folder, { withFileTypes: true });
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		return code === "ENOENT" || code === "ENOTDIR" ? [] : null;
	}
}

/**
 * Claude keeps a conversation directly in its project's folder, and its
 * subagents' further down. Codex files rollouts by date. A symlink is neither a
 * file nor a folder to these checks, so the search stays inside.
 */
async function listFiles(
	home: string,
	provider: AttentionProvider,
): Promise<Listing> {
	const listing: Listing = {
		files: new Map(),
		lostFiles: [],
		lostFolders: 0,
	};
	const add = async (folder: string, name: string, id: string) => {
		if (!isConversationId(id)) return;
		const path = join(folder, name);
		let file: SourceFile;
		try {
			const { size, mtimeMs, birthtimeMs } = await stat(path);
			file = { path, size, mtimeMs, birthtimeMs };
		} catch {
			listing.lostFiles.push(id);
			return;
		}
		const of = listing.files.get(id);
		if (of) of.push(file);
		else listing.files.set(id, [file]);
	};
	const walk = async (folder: string, depth: number): Promise<void> => {
		const entries = await entriesOf(folder);
		if (entries === null) listing.lostFolders++;
		for (const entry of entries ?? []) {
			if (entry.isDirectory()) {
				if (provider === "codex" || depth === 0) {
					await walk(join(folder, entry.name), depth + 1);
				}
				continue;
			}
			if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
			const stem = entry.name.slice(0, -".jsonl".length);
			if (provider === "claude" && depth === 1) {
				await add(folder, entry.name, stem);
			}
			if (provider === "codex" && stem.startsWith("rollout-")) {
				await add(folder, entry.name, stem.slice(-36));
			}
		}
	};
	const root =
		provider === "claude"
			? join(home, ".claude", "projects")
			: join(home, ".codex", "sessions");
	await walk(root, 0);
	return listing;
}

/** The whole file, or null if it has grown past the limit. */
async function readText(path: string): Promise<string | null> {
	const handle = await open(path, "r");
	try {
		const { size } = await handle.stat();
		return size > MAX_TRANSCRIPT_BYTES ? null : await handle.readFile("utf8");
	} finally {
		await handle.close();
	}
}

type Parsed =
	| {
			ok: true;
			records: TranscriptRecord[];
			/** This conversation and those it was forked from, where that is said. */
			lineage: string[];
			/** The CLI version of the turn that started with this prompt. */
			versionOf: (turnId: string) => string | null;
			/** Whether a terminal showed the turn; null when nothing says. */
			interactive: (turnId: string) => boolean | null;
	  }
	| { ok: false; reason: string };

const unverified: Parsed = { ok: false, reason: "identity not verified" };

function parseClaude(text: string, id: string): Parsed {
	const parsed = parseClaudeTranscript(text, id);
	if (!parsed.ok || parsed.identified !== true) return unverified;
	const lines = new Map(jsonLines(text).map((r) => [r.uuid, r]));
	return {
		ok: true,
		records: parsed.records,
		lineage: [],
		versionOf: (turnId) => asString(lines.get(turnId)?.version),
		// A resumed conversation can change hands, so each prompt says its own.
		interactive: (turnId) => {
			const entrypoint = asString(lines.get(turnId)?.entrypoint);
			return entrypoint === null ? null : entrypoint === "cli";
		},
	};
}

function parseCodex(text: string, id: string): Parsed {
	const first = jsonLines(text.slice(0, text.indexOf("\n") + 1))[0];
	const meta =
		first?.type === "session_meta" ? asObject(first.payload) : undefined;
	if (meta?.id !== id) return unverified;
	const parsed = parseCodexRollout(text, id);
	if (!parsed.ok) {
		return parsed.reason === "subagent-transcript"
			? { ok: false, reason: "subagent transcript" }
			: unverified;
	}
	const version = asString(meta.cli_version);
	// Turn records name no source: the one that started the rollout decides.
	const originator = asString(meta.originator);
	const shown =
		originator === null
			? null
			: TERMINAL_ORIGINATORS.has(originator) && meta.source !== "exec";
	return {
		ok: true,
		records: parsed.records,
		// A fork repeats the opening line of each rollout it descends from.
		lineage: jsonLines(text).flatMap((r) => {
			const opening = r.type === "session_meta" ? asObject(r.payload) : null;
			return [opening?.id, opening?.forked_from_id].flatMap(
				(name) => asString(name) ?? [],
			);
		}),
		versionOf: () => version,
		interactive: () => shown,
	};
}

/**
 * One example per turn whose reply the runtime would have accepted, had it
 * looked when the next turn began, with the prompt each came from.
 */
function examplesOf(
	provider: AttentionProvider,
	conversationId: string,
	parsed: Extract<Parsed, { ok: true }>,
	endedBeforeMs: number,
	leftOut: LeftOut,
): Found[] {
	const { records } = parsed;
	const starts = records.flatMap((r, i) =>
		r.kind === "turn-start" ? [i] : [],
	);
	const hash = createHash("sha256")
		.update(conversationId)
		.digest("hex")
		.slice(0, 12);
	const earlier: TranscriptRecord[] = [];
	const examples: Found[] = [];
	for (const [n, from] of starts.entries()) {
		const own = records.slice(from, starts[n + 1] ?? records.length);
		const start = own[0] as Extract<TranscriptRecord, { kind: "turn-start" }>;
		const shown =
			start.turnId === null ? true : parsed.interactive(start.turnId);
		if (shown !== true) {
			earlier.push(start);
			count(leftOut, `turn: ${whyNotShown(shown)}`);
			continue;
		}
		const reply = selectReply([...earlier, ...own], {
			generation: 0,
			turn: 0,
			notBefore: Number.NEGATIVE_INFINITY,
			endedAt: Number.POSITIVE_INFINITY,
		});
		earlier.push(start);
		if (reply.kind !== "completed" || start.turnId === null) {
			const why = "reason" in reply ? reply.reason : reply.kind;
			count(leftOut, `turn: ${why}`);
			continue;
		}
		if (reply.completedAt >= endedBeforeMs) {
			count(leftOut, "turn: ended after the split");
			continue;
		}
		const reported = own
			.flatMap((r) =>
				r.kind === "self-report" && r.turnId === start.turnId ? [r.state] : [],
			)
			.at(-1);
		const example: HistoricalExample = {
			caseId: `${provider}-${hash}-t${n + 1}`,
			provider,
			conversationId,
			turn: n + 1,
			request: start.text,
			reply: reply.text,
			cliVersion: parsed.versionOf(start.turnId) ?? "unknown",
			selfReport: STATES.find((state) => state === reported) ?? null,
		};
		examples.push({ example, promptId: start.turnId });
	}
	return examples;
}

type Found = { example: HistoricalExample; promptId: string };

type Conversation = {
	found: Found[];
	/** What a copy or a fork of this conversation names too: prompts and lineage. */
	shares: string[];
	/** When the file was created and last written. */
	age: [number, number];
	/** Why the file, or some of its turns, give no example. */
	leftOut: LeftOut;
};

async function readConversation(
	provider: AttentionProvider,
	id: string,
	files: readonly SourceFile[] | undefined,
	endedBeforeMs: number,
): Promise<Conversation> {
	const leftOut: LeftOut = {};
	const none = (reason: string) => {
		count(leftOut, `conversation: ${reason}`);
		return { found: [], shares: [], age: [0, 0], leftOut } as Conversation;
	};
	const [file, second] = files ?? [];
	if (!file) return none("not found");
	if (second) return none("ambiguous file");
	let text: string | null;
	try {
		text = await readText(file.path);
	} catch {
		return none("unreadable");
	}
	if (text === null) return none("over the size limit");
	const parsed =
		provider === "claude" ? parseClaude(text, id) : parseCodex(text, id);
	if (!parsed.ok) return none(parsed.reason);
	const prompts = parsed.records.flatMap((r) =>
		r.kind === "turn-start" && r.turnId !== null ? [r.turnId] : [],
	);
	const shown = prompts.map(parsed.interactive);
	if (shown.length > 0 && !shown.includes(true)) {
		return none(whyNotShown(shown.includes(false) ? false : null));
	}
	return {
		found: examplesOf(provider, id, parsed, endedBeforeMs, leftOut),
		shares: [...new Set([...prompts, ...parsed.lineage])],
		age: [file.birthtimeMs, file.mtimeMs],
		leftOut,
	};
}

const whyNotShown = (shown: false | null) =>
	shown === false ? "headless" : "interactivity not recorded";

async function inBatches<T, R>(
	items: readonly T[],
	done: (results: readonly R[]) => boolean,
	read: (item: T) => Promise<R>,
): Promise<void> {
	for (let i = 0; i < items.length; i += PARALLEL) {
		if (done(await Promise.all(items.slice(i, i + PARALLEL).map(read)))) return;
	}
}

/** The conversations that share each name more than one of them holds. */
function sharing(shares: ReadonlyMap<string, readonly string[]>): string[][] {
	const holders = new Map<string, Set<string>>();
	for (const [id, names] of shares) {
		for (const name of names) {
			const held = holders.get(name);
			if (held) held.add(id);
			else holders.set(name, new Set([id]));
		}
	}
	const groups = new Map(
		[...holders.values()]
			.filter((held) => held.size > 1)
			.map((held) => {
				const ids = [...held].sort();
				return [ids.join(), ids];
			}),
	);
	return [...groups.values()];
}

/**
 * The most recently written conversations that hold a completed reply, and
 * which of them are copies of one another in part.
 */
export async function discoverConversations(
	home: string,
	provider: AttentionProvider,
	o: { limit: number; endedBeforeMs: number },
): Promise<{
	conversations: string[];
	leftOut: LeftOut;
	together: string[][];
}> {
	const newest = (files: readonly SourceFile[]) =>
		Math.max(...files.map((f) => f.mtimeMs));
	const listing = await listFiles(home, provider);
	const listed = [...listing.files].sort(
		([a, x], [b, y]) => newest(y) - newest(x) || a.localeCompare(b),
	);
	const conversations: string[] = [];
	const shares = new Map<string, string[]>();
	const leftOut: LeftOut = {};
	const lost =
		listing.lostFolders +
		listing.lostFiles.filter((id) => !listing.files.has(id)).length;
	if (lost > 0) count(leftOut, "unreadable", lost);
	await inBatches(
		listed,
		(results: readonly (Conversation & { id: string })[]) => {
			for (const result of results) {
				if (conversations.length >= o.limit) return true;
				if (result.found.length > 0) {
					conversations.push(result.id);
					shares.set(result.id, result.shares);
					continue;
				}
				// The reason a whole file was passed over, not its turns' reasons.
				const [reason] = Object.keys(result.leftOut).filter((k) =>
					k.startsWith("conversation: "),
				);
				count(
					leftOut,
					reason?.slice("conversation: ".length) ?? "no completed reply",
				);
			}
			return conversations.length >= o.limit;
		},
		async ([id, files]) => ({
			id,
			...(await readConversation(provider, id, files, o.endedBeforeMs)),
		}),
	);
	return { conversations, leftOut, together: sharing(shares) };
}

/**
 * The named conversations' examples, in the order given. A copied reply is
 * kept only in the oldest file that holds it.
 */
export async function readHistory(
	home: string,
	provider: AttentionProvider,
	conversations: readonly string[],
	endedBeforeMs = Number.POSITIVE_INFINITY,
): Promise<{ examples: HistoricalExample[]; leftOut: LeftOut }> {
	const listing = await listFiles(home, provider);
	const read: Conversation[] = [];
	const leftOut: LeftOut = {};
	if (listing.lostFolders > 0) {
		count(leftOut, "folder: unreadable", listing.lostFolders);
	}
	const lost = new Set(
		listing.lostFiles.filter((id) => !listing.files.has(id)),
	);
	const gone = conversations.filter((id) => lost.has(id)).length;
	if (gone > 0) count(leftOut, "conversation: unreadable", gone);
	await inBatches(
		conversations.filter((id) => !lost.has(id)),
		(results: readonly Conversation[]) => {
			for (const result of results) {
				read.push(result);
				for (const [reason, n] of Object.entries(result.leftOut)) {
					count(leftOut, reason, n);
				}
			}
			return false;
		},
		(id) =>
			readConversation(provider, id, listing.files.get(id), endedBeforeMs),
	);
	const originals = new Map<string, Found>();
	for (const { found } of [...read].sort(
		(a, b) => a.age[0] - b.age[0] || a.age[1] - b.age[1],
	)) {
		for (const one of found) {
			if (!originals.has(one.promptId)) originals.set(one.promptId, one);
		}
	}
	const kept = new Set(originals.values());
	const all = read.flatMap((c) => c.found);
	const examples = all.flatMap((one) => (kept.has(one) ? [one.example] : []));
	if (examples.length < all.length) {
		count(leftOut, "turn: copied", all.length - examples.length);
	}
	return { examples, leftOut };
}

export async function loadExamples(
	home: string,
	provider: AttentionProvider,
	conversations: readonly string[],
): Promise<HistoricalExample[]> {
	return (await readHistory(home, provider, conversations)).examples;
}

function outsideGit(path: string): void {
	if (isInsideGitWorktree(path)) {
		throw new Error(`refusing to use a path inside a Git worktree: ${path}`);
	}
}

const keyOf = (provider: AttentionProvider, id: string) => `${provider}:${id}`;

function idsOf(keys: readonly string[], provider: AttentionProvider): string[] {
	const prefix = keyOf(provider, "");
	return keys
		.filter((key) => key.startsWith(prefix))
		.map((key) => key.slice(prefix.length));
}

export const FRESH_EVIDENCE_RULE =
	"a split made under another file name after tuning is not fresh evidence";

export async function historySplit(o: {
	home: string;
	file: string;
	seed: number;
	limit?: number;
}): Promise<{ split: Split; lines: string[] }> {
	outsideGit(o.file);
	// Refused again when writing; this spares the scan.
	if (existsSync(o.file)) throw new Error(`${o.file} already exists`);
	const conversations: string[] = [];
	const together: string[][] = [];
	const lines: string[] = [];
	const endedBeforeMs = Date.now();
	for (const provider of PROVIDERS) {
		const found = await discoverConversations(o.home, provider, {
			limit: o.limit ?? 200,
			endedBeforeMs,
		});
		conversations.push(...found.conversations.map((id) => keyOf(provider, id)));
		for (const group of found.together) {
			together.push(group.map((id) => keyOf(provider, id)));
		}
		lines.push(`${provider}: ${found.conversations.length} conversations`);
		for (const [reason, n] of Object.entries(found.leftOut).sort()) {
			lines.push(`${provider} left out, ${reason}: ${n}`);
		}
	}
	// An empty split would still have to be deleted by hand to try again.
	if (conversations.length === 0) {
		throw new Error(`no conversations with a completed reply under ${o.home}`);
	}
	const split = createSplit({
		file: o.file,
		seed: o.seed,
		conversations,
		evaluationShare: 0.5,
		together,
	});
	lines.push(
		`tuning: ${split.tuning.length}, evaluation: ${split.evaluation.length}`,
		`warning: ${FRESH_EVIDENCE_RULE}`,
	);
	return { split, lines };
}

const INTENT_CAPABILITY = {
	waiting: "conversational-waiting",
	ready: "ready",
	unknown: "unknown",
} as const;

type Judged = {
	example: HistoricalExample;
	intent: keyof typeof INTENT_CAPABILITY;
	rule: string;
};

const judge = (example: HistoricalExample): Judged => ({
	example,
	...classifyReply(example.reply),
});

/** An example has no timing; its report only says which claim would be right. */
function reference(
	{ example }: Judged,
	capability: Capability,
): ReferenceEvent {
	return {
		caseId: example.caseId,
		sessionId: example.caseId,
		turn: example.turn,
		capability,
		startMs: null,
		endMs: null,
		onset: "none",
	};
}

function entry({ example, intent, rule }: Judged): PredictedEntry {
	return {
		sessionId: example.caseId,
		caseId: example.caseId,
		turn: example.turn,
		capability: INTENT_CAPABILITY[intent],
		atMs: null,
		rule,
	};
}

/**
 * A bare `waiting` is never a reference of either kind: here it only marks a
 * `ready` claim wrong. A `ready` report does the same to a waiting claim.
 */
function scoreRows(
	provider: AttentionProvider,
	judged: readonly Judged[],
): ReportInput["rows"] {
	const reported = (state: string) =>
		judged.filter((j) => j.example.selfReport === state);
	const ready = reported("ready").map((j) => reference(j, "ready"));
	const waiting = reported("waiting").map((j) =>
		reference(j, "explicit-waiting"),
	);
	const unlabelled = judged.length - ready.length - waiting.length;
	const entries = judged.map(entry);
	const cliVersions = [
		...new Set(judged.map((j) => j.example.cliVersion)),
	].sort();
	const row = (
		capability: Capability,
		references: ReferenceEvent[],
		uncertain: number,
	): ReportInput["rows"][number] => ({
		provider,
		capability,
		variant: "candidate",
		labelSource: "self-report",
		cliVersions,
		score: scoreCapability({
			capability,
			references,
			entries,
			labelled: [],
			uncertain,
			unlabelled,
		}),
	});
	return [
		row("conversational-waiting", ready, waiting.length),
		row("ready", [...ready, ...waiting], 0),
	];
}

function combinedWaits(judged: readonly Judged[]) {
	const references = judged.flatMap((j) => {
		const { selfReport } = j.example;
		if (selfReport === "waiting") return [reference(j, "explicit-waiting")];
		return selfReport === "ready" ? [reference(j, "ready")] : [];
	});
	return scoreCapability({
		capability: "explicit-waiting",
		references,
		entries: judged
			.map(entry)
			.map((e) =>
				e.capability === "conversational-waiting"
					? { ...e, capability: "explicit-waiting" as const }
					: e,
			),
		labelled: [],
		uncertain: 0,
		unlabelled: 0,
	});
}

/** Why no Codex reply is ever labelled by a model. */
export const CODEX_SKIPPED = "Codex cannot be run with its tools removed";

type Covered = Judged & { label: CachedLabel };
type Refused = Judged & { cause: RefusalCause };

/** The replies with a cached model label, and why each other one has none. */
function modelLabels(cache: string, judged: readonly Judged[]) {
	const labels = readCache(cache);
	const { failures } = readFailures(cache);
	const covered: Covered[] = [];
	const refused: Refused[] = [];
	const uncovered: Record<string, number> = {};
	for (const one of judged) {
		const { caseId, provider } = one.example;
		if (provider !== "claude") {
			count(uncovered, `isolation: ${CODEX_SKIPPED}`);
			continue;
		}
		const blinded = blindExcerpt(one.example);
		if (!blinded.ok) {
			refused.push({ ...one, cause: blinded.cause });
			count(uncovered, "blinding");
			continue;
		}
		const label = labels.find(blinded.excerpt);
		if (label) covered.push({ ...one, label });
		else count(uncovered, failures[caseId]?.reason ?? "not drawn");
	}
	return { covered, refused, uncovered };
}

/** Whether the refused replies are of another kind than the labelled ones. */
function refusalRows(
	provider: AttentionProvider,
	judged: readonly Judged[],
	covered: readonly Covered[],
	refused: readonly Refused[],
): (string | number)[][] {
	const groups: [string, string, (j: Judged) => boolean][] = [
		["all", "all", () => true],
		...[...STATES, null].map((state): (typeof groups)[number] => [
			"self-report",
			state ?? "no report",
			(j) => j.example.selfReport === state,
		]),
		...(["waiting", "ready", "unknown"] as const).map(
			(intent): (typeof groups)[number] => [
				"verdict",
				intent,
				(j) => j.intent === intent,
			],
		),
	];
	return groups.flatMap(([by, value, within]) => {
		const replies = judged.filter(within).length;
		if (replies === 0) return [];
		const out = refused.filter(within);
		return [
			[
				...[provider, by, value, replies],
				...[covered.filter(within).length, out.length],
				...REFUSAL_CAUSES.map((c) => out.filter((r) => r.cause === c).length),
			],
		];
	});
}

/** Everything the cache says was spent, on either side of the split. */
function cacheTotals(cache: string): { tokens: number; damaged: number } {
	const labels = readCache(cache);
	const { failures, damaged } = readFailures(cache);
	const failed = Object.values(failures).reduce((n, f) => n + f.tokens, 0);
	return { tokens: labels.tokens + failed, damaged: labels.damaged + damaged };
}

/** The same rows as for self-reports, over the replies a model labelled. */
function modelRows(
	provider: AttentionProvider,
	covered: readonly Covered[],
	uncovered: number,
): ReportInput["rows"] {
	const references = covered.flatMap((one) => {
		const { label } = one.label;
		if (label === "uncertain") return [];
		return [
			reference(one, label === "waiting" ? "conversational-waiting" : "ready"),
		];
	});
	const entries = covered.map(entry);
	const cliVersions = [
		...new Set(covered.map((j) => j.example.cliVersion)),
	].sort();
	return (["conversational-waiting", "ready"] as const).map((capability) => ({
		provider,
		capability,
		variant: "candidate",
		labelSource: "model",
		cliVersions,
		score: scoreCapability({
			capability,
			references,
			entries,
			labelled: [],
			uncertain: covered.length - references.length,
			unlabelled: uncovered,
		}),
	}));
}

export async function historyScore(o: {
	home: string;
	file: string;
	out: string;
	cli?: AttentionProvider;
	/** A label cache; its model labels are scored beside the self-reports. */
	cache?: string;
}): Promise<{ input: ReportInput; scores: ReportRow[]; markdown: string }> {
	outsideGit(o.file);
	outsideGit(o.out);
	if (o.cache !== undefined) {
		outsideGit(o.cache);
		if (!existsSync(o.cache)) {
			throw new Error(`no label cache at ${o.cache}: run history label first`);
		}
	}
	const split = readSplit(o.file);
	const providers = o.cli ? [o.cli] : PROVIDERS;

	const rows: ReportInput["rows"] = [];
	const counts: Record<string, number> = {};
	const waits: Record<string, number> = {};
	const selfReported: AttentionProvider[] = [];
	const reportRows: (string | number)[][] = [];
	const conversationRows: (string | number)[][] = [];
	const leftOutRows: (string | number)[][] = [];
	const missedWaits: (string | number)[][] = [];
	const unlabelledRows: (string | number)[][] = [];
	const refusedRows: (string | number)[][] = [];
	const comparedRows: (string | number)[][] = [];
	const agreement: Record<string, string> = {};
	const labellers = new Set<string>();
	let labellingTokens = 0;
	if (o.cache !== undefined) {
		const totals = cacheTotals(o.cache);
		labellingTokens = totals.tokens;
		if (totals.damaged > 0) counts["damaged cache files"] = totals.damaged;
	}

	for (const provider of providers) {
		const ids = idsOf(split.evaluation, provider);
		const { examples, leftOut } = await readHistory(
			o.home,
			provider,
			ids,
			Date.parse(split.createdAt),
		);
		const judged = examples.map(judge);
		counts[`${provider} conversations`] = ids.length;
		counts[`${provider} replies`] = examples.length;

		for (const state of [...STATES, null]) {
			const n = examples.filter((e) => e.selfReport === state).length;
			reportRows.push([provider, state ?? "no report", n]);
		}
		if (examples.some((e) => e.selfReport !== null)) {
			selfReported.push(provider);
		}
		if (judged.length > 0) rows.push(...scoreRows(provider, judged));

		if (o.cache !== undefined && judged.length > 0) {
			const { covered, refused, uncovered } = modelLabels(o.cache, judged);
			counts[`${provider} model labels`] = covered.length;
			if (provider === "claude") {
				refusedRows.push(...refusalRows(provider, judged, covered, refused));
			}
			for (const one of covered) labellers.add(one.label.labellerVersion);
			if (covered.length > 0) {
				const missing = judged.length - covered.length;
				rows.push(...modelRows(provider, covered, missing));
			}
			for (const [reason, n] of Object.entries(uncovered).sort()) {
				unlabelledRows.push([provider, reason, n]);
			}
			for (const state of STATES) {
				for (const label of ["waiting", "ready", "uncertain"]) {
					const n = covered.filter(
						(c) => c.example.selfReport === state && c.label.label === label,
					).length;
					if (n > 0) comparedRows.push([provider, state, label, n]);
				}
			}
			// Only where both name ready or waiting can the two agree.
			const both = covered.filter(
				(c) =>
					(c.example.selfReport === "ready" ||
						c.example.selfReport === "waiting") &&
					c.label.label !== "uncertain",
			);
			if (both.length > 0) {
				const same = both.filter(
					(c) => c.example.selfReport === c.label.label,
				).length;
				agreement[`${provider} self-report and model label agree`] =
					`${same} of ${both.length}`;
			}
		}

		const s = combinedWaits(judged);
		waits[`${provider} candidate labelled`] = s.labelled;
		waits[`${provider} candidate predicted`] = s.predicted;
		waits[`${provider} candidate matched`] = s.truePositives;
		waits[`${provider} candidate false positives`] = s.falsePositives;
		waits[`${provider} candidate missed`] = s.misses;
		if (s.missedCaseIds.length > 0) {
			missedWaits.push([provider, s.missedCaseIds.join(", ")]);
		}

		for (const id of ids) {
			const of = examples.filter((e) => e.conversationId === id);
			const said = (state: string) =>
				of.filter((e) => e.selfReport === state).length;
			const hash = of[0]?.caseId.split("-")[1];
			if (!hash) continue;
			const [asked, finished] = [said("waiting"), said("ready")];
			conversationRows.push([
				provider,
				hash,
				of.length,
				finished,
				asked,
				of.length - finished - asked,
			]);
		}
		for (const [reason, n] of Object.entries(leftOut).sort()) {
			leftOutRows.push([provider, reason, n]);
		}
	}

	const input: ReportInput = {
		meta: {
			sourceRevision: sourceRevision(),
			corpusCommit: null,
			config: {
				cli: providers.join(","),
				"split side": "evaluation",
				"split seed": split.seed,
				"split created": split.createdAt,
				"intent rules version": INTENT_RULES_VERSION,
				"transcript size limit MiB": MAX_TRANSCRIPT_BYTES / 1024 / 1024,
				...(o.cache !== undefined && {
					"rubric version": RUBRIC_VERSION,
					"labeller versions": [...labellers].sort().join("; ") || "none",
					...agreement,
				}),
				generatedAt: new Date().toISOString(),
			},
			counts,
		},
		rows,
		sources: o.cache === undefined ? ["self-report"] : ["self-report", "model"],
		proxyOnly: true,
		selfReported,
		combinedWaits: waits,
		limitations: [
			"Self-reports are the agent's own claims, not verified truth, so no row is judged against the promotion thresholds.",
			"Saved text cannot recreate a terminal screen or say when a prompt appeared: there are no delays, and working, explicit waiting and failed are not tested.",
			"A bare waiting report names no kind of wait: it shows a ready claim to be wrong and counts only in the combined waits.",
			"Right claims of conversational waiting cannot be scored from self-reports, so a precision there covers only claims made while the report said something else.",
			"A reply reported active or failed, or not reported at all, is unlabelled.",
			`Transcripts over ${MAX_TRANSCRIPT_BYTES / 1024 / 1024} MiB are left out.`,
			...(o.cache === undefined
				? []
				: [
						"Model labels are one model's reading of a request and its final reply, not verified truth. It sees no earlier turns.",
						"Model labels and self-reports are scored apart and never merged.",
						"Replies refused for naming a status or a state, for holding recorded data, or for their length or form, are never sent, so the model rows leave them out. What those rows cover is not a random part of the side: see Refused and labelled replies.",
					]),
		],
		labellingTokens,
		tables: [
			...(o.cache === undefined
				? []
				: [
						{
							title: "Self-report and model label",
							note: "Replies that have both.",
							columns: ["CLI", "Self-report", "Model label", "Replies"],
							rows: comparedRows,
						},
						{
							title: "Not labelled by the model",
							note: "These are covered by self-reports only, where there is one.",
							columns: ["CLI", "Reason", "Replies"],
							rows: unlabelledRows,
						},
						{
							title: "Refused and labelled replies",
							note: "Every reply of the side is counted, drawn or not: whether it is refused does not depend on the draw. Where the refused split differently from the labelled, the model rows do not speak for the whole side.",
							columns: [
								...["CLI", "Split by", "Value", "Replies", "Labelled"],
								"Refused",
								...REFUSAL_CAUSES.map(
									(cause) => cause[0].toUpperCase() + cause.slice(1),
								),
							],
							rows: refusedRows,
						},
					]),
			{
				title: "Self-reports",
				note: "The last report each reply's own turn made.",
				columns: ["CLI", "Report", "Replies"],
				rows: reportRows,
			},
			{
				title: "Combined waits: missed cases",
				note: "Replies reported as waiting that were not read as asking.",
				columns: ["CLI", "Missed case IDs"],
				rows: missedWaits,
			},
			{
				title: "Conversations",
				note: "The evaluation side of the split; a case ID carries its conversation's hash.",
				columns: [
					"CLI",
					"Conversation",
					"Replies",
					"Ready",
					"Waiting",
					"Unlabelled",
				],
				rows: conversationRows,
			},
			{
				title: "Left out",
				note: "Conversations and turns that gave no example.",
				columns: ["CLI", "Reason", "Count"],
				rows: leftOutRows,
			},
		],
	};
	return { input, ...(await writeReport(o.out, input)) };
}

/** Sessions run at once, and failures in a row that end the run. */
const LABELLERS = 2;
const GIVE_UP_AFTER = 3;
/** Failures that end the run: the reason stored, and what the run says. */
const STOPS: Record<FailureDetail, { reason: string; said: string }> = {
	"account-limit": {
		reason: "account limit",
		said: "stopped: the account has reached its limit",
	},
	"input-tokens": {
		reason: "isolation (token check)",
		said: "stopped: an excerpt turn read more input tokens than its excerpt explains",
	},
	"after-excerpt": {
		reason: "isolation (after the excerpt)",
		said: "stopped: isolation did not hold after an excerpt was sent",
	},
};

/**
 * Labels up to `max` more Claude replies of one side, drawn in an order set by
 * the split's seed alone. What is labelled so far is a random sample only of
 * the replies that can be sent: refused ones never get a label, and those that
 * failed before are left for last.
 */
export async function historyLabel(o: {
	home: string;
	file: string;
	cache: string;
	max: number;
	side: "tuning" | "evaluation";
	spawn: SpawnFn;
	model: string;
	managedSettings?: readonly string[];
}): Promise<string[]> {
	outsideGit(o.file);
	outsideGit(o.cache);
	const split = readSplit(o.file);
	const { examples } = await readHistory(
		o.home,
		"claude",
		idsOf(split[o.side], "claude"),
		Date.parse(split.createdAt),
	);
	const drawn = shuffled(
		[...examples].sort((a, b) => a.caseId.localeCompare(b.caseId)),
		split.seed,
	);

	const cache = readCache(o.cache);
	const { failures, damaged } = readFailures(o.cache);
	const notLabelled: Record<string, number> = {};
	const waiting = new Map<string, HistoricalExample>();
	let cached = 0;
	for (const example of drawn) {
		const blinded = blindExcerpt(example);
		if (!blinded.ok) count(notLabelled, "blinding");
		else if (cache.find(blinded.excerpt)) cached++;
		else if (!waiting.has(blinded.excerpt)) {
			waiting.set(blinded.excerpt, example);
		}
	}

	// Those that failed before come last, so they cannot hold back the rest.
	const failedBefore = ([, e]: [string, HistoricalExample]) =>
		Number(e.caseId in failures);
	const queue = [...waiting]
		.sort((a, b) => failedBefore(a) - failedBefore(b))
		.slice(0, o.max);
	const labels: string[] = [];
	let tokens = 0;
	let failedInARow = 0;
	let stopped = false;
	/** Why the run ended early, where one failure is enough. */
	const stops = new Set<string>();
	/** Aborted from within a session, before that session's process has ended. */
	const halt = new AbortController();
	const label = async () => {
		while (!stopped && !halt.signal.aborted) {
			const next = queue.shift();
			if (!next) return;
			const [excerpt, example] = next;
			const { caseId } = example;
			const outcome = await labelExample(example, {
				spawn: o.spawn,
				model: o.model,
				managedSettings: o.managedSettings,
				halt,
			});
			tokens += outcome.tokens ?? 0;
			// An earlier attempt at this reply was paid for too.
			const spent = (failures[caseId]?.tokens ?? 0) + (outcome.tokens ?? 0);
			if (outcome.ok) {
				writeLabel(o.cache, excerpt, { ...outcome, tokens: spent, caseId });
				delete failures[caseId];
				labels.push(`${caseId} ${outcome.label}`);
				failedInARow = 0;
			} else {
				const stop = outcome.detail && STOPS[outcome.detail];
				const reason = stop?.reason ?? outcome.reason;
				failures[caseId] = { reason, tokens: spent };
				count(notLabelled, reason);
				failedInARow++;
				if (stop) stops.add(stop.said);
				stopped ||=
					stop !== undefined ||
					outcome.reason === "cli-missing" ||
					failedInARow >= GIVE_UP_AFTER;
			}
			writeFailures(o.cache, failures);
		}
	};
	// Written even when empty: a later score then finds the folder.
	writeFailures(o.cache, failures);
	await Promise.all(Array.from({ length: LABELLERS }, label));

	return [
		`claude side: ${o.side}`,
		`replies: ${examples.length}`,
		`already labelled: ${cached}`,
		`labelled now: ${labels.length}`,
		...labels.sort(),
		...Object.entries(notLabelled)
			.sort()
			.map(([reason, n]) => `not labelled, ${reason}: ${n}`),
		...stops,
		...(cache.damaged + damaged > 0
			? [`damaged cache files: ${cache.damaged + damaged}`]
			: []),
		`labelling tokens: ${tokens}`,
	];
}

/** Agreements to look at however little disagrees. */
const MIN_AGREEMENTS = 10;

/** Only replies with a report that can agree or disagree with a verdict. */
function agrees({ example, intent }: Judged): boolean | null {
	const { selfReport } = example;
	if (selfReport !== "ready" && selfReport !== "waiting") return null;
	return intent === selfReport;
}

export async function historyErrors(o: {
	home: string;
	file: string;
	cli?: AttentionProvider;
	showText?: boolean;
}): Promise<string[]> {
	outsideGit(o.file);
	if (o.showText && o.cli !== "claude") {
		throw new Error(
			"--show-text needs --cli claude: Codex reply text may only go to Codex, and this output may be read by Claude",
		);
	}
	const split = readSplit(o.file);
	const lines: string[] = [];
	for (const provider of o.cli ? [o.cli] : PROVIDERS) {
		const { examples } = await readHistory(
			o.home,
			provider,
			idsOf(split.tuning, provider),
			Date.parse(split.createdAt),
		);
		const judged = examples
			.map(judge)
			.sort((a, b) => a.example.caseId.localeCompare(b.example.caseId));
		const wrong = judged.filter((j) => agrees(j) === false);
		const right = judged.filter((j) => agrees(j) === true);
		const sample = new Set(
			shuffled(right, split.seed).slice(
				0,
				Math.max(MIN_AGREEMENTS, wrong.length),
			),
		);
		lines.push(
			`${provider} tuning replies: ${judged.length}, disagreements: ${wrong.length}, agreements: ${right.length}, sampled: ${sample.size}`,
		);
		for (const j of judged) {
			const kind = wrong.includes(j)
				? "disagree"
				: sample.has(j)
					? "agree"
					: null;
			if (!kind) continue;
			const { caseId, selfReport, reply } = j.example;
			lines.push(
				`${caseId} ${kind} verdict=${j.intent} rule=${j.rule} self-report=${selfReport}`,
			);
			if (o.showText) {
				for (const line of reply.split("\n")) lines.push(`  | ${line}`);
			}
		}
	}
	return lines;
}
