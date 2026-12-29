// Scores what the shadow wrote down against the agents' own status reports.
//
// A report says which state its turn was in, not when that state began, so
// nothing here is timed, and a claim is called wrong only where a report can
// show it. It prints only IDs, counts and the names of rules and states: a
// capture also holds screens and worktree paths.
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

import {
	byAge,
	type CaptureName,
	parseCaptureName,
} from "../../../services/attention/shadow/capture-files.js";
import type { CaptureRecord } from "../../../services/attention/shadow/capture-store.js";
import type { AttentionProvider } from "../../../services/attention/types.js";
import type { WorktreeAttentionDisplay as Displayed } from "../../../src/features/workspace/logic/sidebar-shell-summary.js";
import { sourceRevision } from "./evaluate.js";
import { capabilityOf, type PredictedEntry } from "./replay.js";
import { CAPABILITIES, PROVIDERS, type ReportInput } from "./report.js";
import {
	type Capability,
	type CapabilityScore,
	type ReferenceEvent,
	scoreCapability,
} from "./score.js";

/** Every string a report may print: no spaces and no slashes. */
const word = z.string().regex(/^[\w.:-]{1,64}$/);
const provider = z.enum(["claude", "codex"]);
const at = { ts: z.number() };

/** A record of every word, so that one the app gains or drops fails to compile. */
const oneOf = <T extends string>(words: Record<T, true>) =>
	z.enum(Object.keys(words) as [T, ...T[]]);

const RECORD = z.discriminatedUnion("type", [
	z.object({
		...at,
		type: z.literal("candidate"),
		terminalSessionId: word,
		worktreeId: z.string(),
		provider,
		state: z.enum([
			...["working", "explicit-waiting", "conversational-waiting"],
			...["ready", "failed", "idle", "unknown"],
		] as const),
		rule: word,
		since: z.number(),
		emittedAt: z.number(),
		generation: z.number(),
		turn: z.number(),
	}),
	z.object({
		...at,
		type: z.literal("report"),
		worktreeId: z.string(),
		state: z.enum(["active", "waiting", "ready", "failed"]),
		attribution: z.discriminatedUnion("kind", [
			z.object({
				kind: z.literal("confirmed"),
				terminalSessionId: word,
				provider,
				conversationId: z.string(),
				generation: z.number(),
				turn: z.number(),
				turnStartedAt: z.number(),
			}),
			z.object({
				kind: z.literal("ambiguous"),
				reason: z.enum([
					...["no-agent", "several-agents", "unpublished-terminal"],
					...["unbound", "no-open-turn", "not-in-transcript"],
				] as const),
			}),
		]),
	}),
	z.object({
		...at,
		type: z.literal("shown"),
		worktreeId: z.string(),
		state: oneOf<Displayed["state"] | "none">({
			actionRequired: true,
			ready: true,
			active: true,
			idle: true,
			exited: true,
			none: true,
		}),
		source: oneOf<Displayed["source"] | "none">({
			session: true,
			process: true,
			none: true,
		}),
	}),
	z.object({
		...at,
		type: z.literal("snapshot"),
		terminalSessionId: word,
		reason: z.enum(["transition", "disagreement", "random"]),
		frame: z.object({
			cols: z.number(),
			rows: z.number(),
			lines: z.array(z.string()),
			cursorRow: z.number(),
			cursorCol: z.number(),
			altScreen: z.boolean(),
			title: z.string().nullable(),
		}),
	}),
	z.object({
		...at,
		type: z.literal("gap"),
		terminalSessionId: word,
		kind: z.enum(["missing-frame", "late-wake"]),
		lateMs: z.number(),
	}),
	z.object({ ...at, type: z.literal("dropped"), count: z.number() }),
]);

function parseLine(line: string): CaptureRecord | null {
	try {
		return RECORD.safeParse(JSON.parse(line)).data ?? null;
	} catch {
		return null;
	}
}

const isMissing = (error: unknown) =>
	["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");

/**
 * Reads only the store's event files, so it can run while an app is writing to
 * the folder. It must never open the writer's lock: closing any descriptor on
 * that file drops the lock.
 */
export function readCaptureFiles(dir: string): {
	records: CaptureRecord[];
	/** Torn by a write still in progress, or not the store's. */
	skippedLines: number;
} {
	const records: CaptureRecord[] = [];
	let skippedLines = 0;
	let names: string[] = [];
	try {
		names = readdirSync(dir);
	} catch (error) {
		if (!isMissing(error)) throw error;
	}
	const files = names
		.flatMap((name) => {
			const parsed: CaptureName | null = parseCaptureName(name);
			return parsed ? [{ name, ...parsed }] : [];
		})
		.sort(byAge);
	for (const { name } of files) {
		const path = join(dir, name);
		let text: string;
		try {
			if (!lstatSync(path).isFile()) continue;
			text = readFileSync(path, "utf8");
		} catch (error) {
			// The writer has removed it since the folder was listed.
			if (isMissing(error)) continue;
			throw error;
		}
		for (const line of text.split("\n")) {
			if (line === "") continue;
			const record = parseLine(line);
			if (record) records.push(record);
			else skippedLines++;
		}
	}
	return { records, skippedLines };
}

export function readCapture(dir: string): CaptureRecord[] {
	return readCaptureFiles(dir).records;
}

type Reported = Extract<CaptureRecord, { type: "report" }>["state"];

/** One turn of one agent in one terminal. */
type Turn = {
	provider: AttentionProvider;
	number: number;
	/** What the candidate announced, in order. */
	claims: PredictedEntry[];
	/** What the agent reported, in order, a repeated state once. */
	said: Reported[];
};

const turnName = (terminal: string, generation: number, turn: number) =>
	`${terminal}:g${generation}:t${turn}`;

function turnsOf(records: readonly CaptureRecord[]) {
	const turns = new Map<string, Turn>();
	const cut = new Set<string>();
	const unassociated: Record<string, number> = {};
	let [truncated, missingFrames, gaps, dropped] = [0, 0, 0, 0];
	// A report is appended late, under an earlier time: it shows nothing kept.
	const oldest = records.reduce(
		(ms, r) => (r.type === "report" ? ms : Math.min(ms, r.ts)),
		Infinity,
	);
	const turn = (name: string, of: AttentionProvider, number: number) => {
		let found = turns.get(name);
		if (!found) {
			found = { provider: of, number, claims: [], said: [] };
			turns.set(name, found);
		}
		return found;
	};

	// An attributed report is written only once its call is found.
	for (const r of [...records].sort((a, b) => a.ts - b.ts)) {
		if (r.type === "gap") {
			if (r.kind === "missing-frame") missingFrames++;
			else gaps++;
		} else if (r.type === "dropped") {
			dropped += r.count;
		} else if (r.type === "candidate" && r.turn > 0) {
			const name = turnName(r.terminalSessionId, r.generation, r.turn);
			turn(name, r.provider, r.turn).claims.push({
				sessionId: name,
				caseId: name,
				turn: r.turn,
				capability: capabilityOf(r),
				atMs: null,
				rule: r.rule,
			});
		} else if (r.type === "report") {
			const { attribution: a } = r;
			if (a.kind === "ambiguous") {
				unassociated[a.reason] = (unassociated[a.reason] ?? 0) + 1;
				continue;
			}
			const name = turnName(a.terminalSessionId, a.generation, a.turn);
			// Its earlier verdicts may be gone, so it is neither hit nor miss.
			if (a.turnStartedAt < oldest) {
				truncated++;
				cut.add(name);
				continue;
			}
			const { said } = turn(name, a.provider, a.turn);
			if (said.at(-1) !== r.state) said.push(r.state);
		}
	}
	for (const name of cut) turns.delete(name);
	return { turns, unassociated, truncated, missingFrames, gaps, dropped };
}

/** An untimed example: it says only which claim would be right. */
function reference(
	name: string,
	turn: number,
	capability: Capability,
): ReferenceEvent {
	return {
		caseId: name,
		sessionId: name,
		turn,
		capability,
		startMs: null,
		endMs: null,
		onset: "unreliable",
	};
}

/** A bare `waiting` names no kind of wait, so it is a reference of neither. */
const NAMES: Record<Reported, Capability | null> = {
	active: "working",
	waiting: null,
	ready: "ready",
	failed: "failed",
};
const STATES = Object.keys(NAMES) as Reported[];

/**
 * The claims of a turn end that the turn's last report shows to be wrong. Work
 * and prompts come and go within any turn, so no report can deny one.
 */
const DENIED_BY: Record<Reported, readonly string[]> = {
	active: [],
	waiting: ["ready", "failed"],
	ready: ["conversational-waiting", "failed"],
	failed: ["ready", "conversational-waiting"],
};

/** Announced once a turn; a second announcement is one too many. */
const TURN_ENDS = new Set(["ready", "conversational-waiting", "failed"]);

/**
 * A right claim of these can go unscored (no report names it) while a wrong
 * one is counted, or none can be counted: a precision would mislead.
 */
const NO_PRECISION = new Set<Capability>(["working", "conversational-waiting"]);

function scoreTurns(
	turns: readonly (readonly [string, Turn])[],
	o: {
		capability: Capability;
		/** The claims scored as `capability`, and the report that names it. */
		claims: readonly string[];
		reported: Reported | undefined;
		uncertain: number;
		unlabelled: number;
	},
): CapabilityScore {
	const references: ReferenceEvent[] = [];
	const entries: PredictedEntry[] = [];
	for (const [name, turn] of turns) {
		const wanted = turn.said.filter((state) => state === o.reported).length;
		const last = turn.said.at(-1);
		const isDenied = (claim: PredictedEntry) =>
			last !== undefined && DENIED_BY[last].includes(claim.capability);
		const own = turn.claims.filter(
			(claim) => o.claims.includes(claim.capability) && !isDenied(claim),
		);
		const ends = new Map<string, PredictedEntry>();
		const repeats = new Set<PredictedEntry>();
		for (const claim of own) {
			if (!TURN_ENDS.has(claim.capability)) continue;
			if (ends.has(claim.capability)) repeats.add(claim);
			else ends.set(claim.capability, claim);
		}
		// What may match the reports: an end of the turn before a prompt in it.
		const chosen = new Set(
			[...new Set([...ends.values(), ...own])].slice(0, wanted),
		);
		// Another case, so that a denied claim is counted but never matches.
		const denied = `${name}:denied`;
		for (const claim of turn.claims) {
			if (!o.claims.includes(claim.capability)) {
				entries.push(claim);
			} else if (isDenied(claim)) {
				entries.push({ ...claim, capability: o.capability, caseId: denied });
				// The detector did say something, so a miss is no abstention.
				entries.push({ ...claim, capability: "working" });
			} else {
				const judged = chosen.has(claim) || (wanted > 0 && repeats.has(claim));
				entries.push({
					...claim,
					capability: o.capability,
					// Without a case it is counted as unscored.
					caseId: judged ? name : undefined,
				});
			}
		}
		for (let k = 0; k < wanted; k++) {
			references.push(reference(name, turn.number, o.capability));
		}
		// A reference of another capability: it only lets the claim be judged.
		if (
			turn.claims.some((c) => o.claims.includes(c.capability) && isDenied(c))
		) {
			references.push(reference(denied, turn.number, "working"));
		}
	}
	const score = scoreCapability({
		capability: o.capability,
		references,
		entries,
		labelled: [],
		uncertain: o.uncertain,
		unlabelled: o.unlabelled,
	});
	return NO_PRECISION.has(o.capability) ? { ...score, precision: null } : score;
}

export function liveReferences(records: readonly CaptureRecord[]): {
	references: ReferenceEvent[];
	/** Waits reported: of neither kind, so scored only together. */
	combinedWaits: number;
	unassociated: Record<string, number>;
	/** Confirmed reports of turns that began before the oldest record. */
	truncated: number;
	missingFrames: number;
	gaps: number;
	dropped: number;
} {
	const { turns, ...counts } = turnsOf(records);
	const references: ReferenceEvent[] = [];
	let combinedWaits = 0;
	for (const [name, turn] of turns) {
		for (const state of turn.said) {
			const capability = NAMES[state];
			if (capability) {
				references.push(reference(name, turn.number, capability));
			} else {
				combinedWaits++;
			}
		}
	}
	return { references, combinedWaits, ...counts };
}

const counted = (n: number, one: string, many = `${one}s`) =>
	`${n} ${n === 1 ? one : many}`;

export function liveInput(dir: string): ReportInput {
	const { records, skippedLines } = readCaptureFiles(dir);
	if (records.length === 0) {
		const skipped =
			skippedLines > 0 ? ` (${counted(skippedLines, "unreadable line")})` : "";
		throw new Error(`no capture records in ${dir}${skipped}`);
	}
	const { turns, unassociated, truncated, missingFrames, gaps, dropped } =
		turnsOf(records);

	const rows: ReportInput["rows"] = [];
	const combined: Record<string, number> = {};
	const missedWaits: string[][] = [];
	const selfReported: AttentionProvider[] = [];
	for (const of of PROVIDERS) {
		const own = [...turns].filter(([, turn]) => turn.provider === of);
		if (own.length === 0) continue;
		const unlabelled = own.filter(([, turn]) => turn.said.length === 0).length;
		const waits = own.reduce(
			(n, [, turn]) => n + turn.said.filter((s) => s === "waiting").length,
			0,
		);
		if (unlabelled < own.length) selfReported.push(of);
		for (const capability of CAPABILITIES) {
			rows.push({
				provider: of,
				capability,
				variant: "candidate",
				labelSource: "self-report",
				cliVersions: [],
				score: scoreTurns(own, {
					capability,
					claims: [capability],
					reported: STATES.find((state) => NAMES[state] === capability),
					uncertain: capability.endsWith("waiting") ? waits : 0,
					unlabelled,
				}),
			});
		}
		const both = scoreTurns(own, {
			capability: "explicit-waiting",
			claims: ["explicit-waiting", "conversational-waiting"],
			reported: "waiting",
			uncertain: 0,
			unlabelled,
		});
		combined[`${of} candidate labelled`] = both.labelled;
		combined[`${of} candidate predicted`] = both.predicted;
		combined[`${of} candidate matched`] = both.truePositives;
		combined[`${of} candidate false positives`] = both.falsePositives;
		combined[`${of} candidate missed`] = both.misses;
		if (both.missedCaseIds.length > 0) {
			missedWaits.push([of, both.missedCaseIds.join(", ")]);
		}
	}

	const shown = new Map<string, [string, string, number]>();
	for (const r of records) {
		if (r.type !== "shown") continue;
		const key = `${r.state} ${r.source}`;
		const row = shown.get(key) ?? [r.state, r.source, 0];
		row[2]++;
		shown.set(key, row);
	}

	const limitations = [
		"Self-reports are the agent's own claims, not verified truth, so no row is judged against the promotion thresholds.",
		"A report says which state its turn was in and not when the state began: there are no delays.",
		"A bare waiting report names no kind of wait: it counts only in the combined waits.",
		"A claim of a finished turn is wrong only where the last report of that turn says it ended otherwise. An agent that went on without reporting again makes a right claim look wrong.",
		"No report can show a claim of working or of an explicit wait to be wrong. Working has no precision, and explicit waiting is not tested.",
		"Right claims of conversational waiting cannot be scored from self-reports, only wrong ones: it has no precision.",
		"A state reported twice in a row in one turn counts once.",
		"A verdict still queued when the app quit, or not yet written when the folder was read, is missing, and its turn reads as a miss.",
		"A capture does not record CLI versions.",
	];
	const missing = [
		[
			truncated,
			`${counted(truncated, "confirmed report")} came from turns that began before the oldest record kept: neither hits nor misses.`,
		],
		[
			missingFrames,
			`${counted(missingFrames, "missing frame")}: the screen could not be read.`,
		],
		[
			gaps,
			`${counted(gaps, "late wake")}: the app was too busy to sample in time.`,
		],
		[
			dropped,
			`${counted(dropped, "record was", "records were")} dropped from a full write queue.`,
		],
		[
			skippedLines,
			`${counted(skippedLines, "line")} skipped: cut off by a write, or not written by this tool's capture.`,
		],
	] as const;
	for (const [n, text] of missing) if (n > 0) limitations.push(text);

	const reports = records.filter((r) => r.type === "report");
	return {
		meta: {
			sourceRevision: sourceRevision(),
			corpusCommit: null,
			config: { generatedAt: new Date().toISOString() },
			counts: {
				records: records.length,
				"lines skipped": skippedLines,
				"self-reports": reports.length,
				"confirmed self-reports": reports.filter(
					(r) => r.attribution.kind === "confirmed",
				).length,
				"confirmed self-reports of truncated turns": truncated,
				"turns seen": turns.size,
				"missing frames": missingFrames,
				"late wakes": gaps,
				"records dropped": dropped,
			},
		},
		rows,
		sources: ["self-report"],
		proxyOnly: true,
		selfReported,
		combinedWaits: combined,
		limitations,
		labellingTokens: 0,
		tables: [
			{
				title: "Combined waits: missed cases",
				note: "Turns reported as waiting in which neither kind of wait was rightly claimed.",
				columns: ["CLI", "Missed case IDs"],
				rows: missedWaits,
			},
			{
				title: "Unassociated reports",
				note: "No one terminal and turn could be named for these, so they are no evidence.",
				columns: ["Reason", "Reports"],
				rows: Object.entries(unassociated).sort(),
			},
			{
				title: "States the app showed",
				note: "These belong to a worktree and not to a terminal, so they are only counted.",
				columns: ["State", "Source", "Count"],
				rows: [...shown.keys()].sort().map((key) => shown.get(key)!),
			},
		],
	};
}
