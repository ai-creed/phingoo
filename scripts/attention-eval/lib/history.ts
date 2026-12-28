// Scores the reply rules on saved conversations, taking the agent's own status
// reports as provisional labels. The text has no screen and no timing, so only
// what a finished reply asks of the user can be tested.
//
// Nothing here may print reply text, except the Claude excerpts that
// `historyErrors` is asked for.
import { createHash } from "node:crypto";
import { type Dirent, existsSync } from "node:fs";
import { mkdir, open, readdir, stat, writeFile } from "node:fs/promises";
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
import { sourceRevision } from "./evaluate.js";
import type { PredictedEntry } from "./replay.js";
import {
	buildReport,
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
	if (
		meta.thread_source === "subagent" ||
		asObject(meta.source)?.subagent !== undefined
	) {
		return { ok: false, reason: "subagent transcript" };
	}
	const parsed = parseCodexRollout(text, id);
	if (!parsed.ok) return unverified;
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
	/**
	 * The prompts a copy of this conversation would hold too. Codex has none:
	 * its parser already drops what a fork inherited.
	 */
	prompts: string[];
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
		return { found: [], prompts: [], age: [0, 0], leftOut } as Conversation;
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
		prompts: provider === "claude" ? prompts : [],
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

/** The conversations that share each prompt more than one of them holds. */
function sharing(prompts: ReadonlyMap<string, readonly string[]>): string[][] {
	const holders = new Map<string, Set<string>>();
	for (const [id, of] of prompts) {
		for (const prompt of of) {
			const held = holders.get(prompt);
			if (held) held.add(id);
			else holders.set(prompt, new Set([id]));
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
	const prompts = new Map<string, string[]>();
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
					prompts.set(result.id, result.prompts);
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
	return { conversations, leftOut, together: sharing(prompts) };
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
			const key = provider === "claude" ? one.promptId : one.example.caseId;
			if (!originals.has(key)) originals.set(key, one);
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

export async function historyScore(o: {
	home: string;
	file: string;
	out: string;
	cli?: AttentionProvider;
}): Promise<{ input: ReportInput; scores: ReportRow[]; markdown: string }> {
	outsideGit(o.file);
	outsideGit(o.out);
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
				generatedAt: new Date().toISOString(),
			},
			counts,
		},
		rows,
		sources: ["self-report"],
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
		],
		labellingTokens: 0,
		tables: [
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
	const { scores, markdown } = buildReport(input);
	const { rows: _unjudged, ...rest } = input;
	await mkdir(o.out, { recursive: true });
	await writeFile(
		join(o.out, "report.json"),
		`${JSON.stringify({ ...rest, scores }, null, "\t")}\n`,
	);
	await writeFile(join(o.out, "report.md"), markdown);
	return { input, scores, markdown };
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
