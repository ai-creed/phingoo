import { z } from "zod";

// state, type, role, agent, actor and kind stay open strings: whisper may add
// values without raising schemaVersion.
export const AutoRunSchema = z.object({
	id: z.string(),
	name: z.string(),
	type: z.string(),
	state: z.string(),
	phase: z.string().nullable(),
	round: z.number().nullable(),
	reason: z.string().nullable(),
	repoRoot: z.string(),
	worktree: z.string(),
	branch: z.string(),
	baseCommit: z.string(),
	createdAt: z.string(),
	restarts: z.number(),
	judgementResumes: z.number(),
	operatorResumes: z.number(),
	maxJudgementResumes: z.number(),
	lastEntryAt: z.string().nullable(),
	turn: z
		.object({
			agent: z.string(),
			role: z.string(),
			round: z.number().nullable(),
			since: z.string(),
		})
		.nullable(),
	quiet: z.boolean().nullable(),
	progress: z
		.object({
			done: z.number(),
			total: z.number(),
			current: z.string().nullable(),
		})
		.nullable(),
	supervisor: z
		.object({ origin: z.string().nullable(), since: z.string() })
		.nullable(),
	startedBy: z.object({ origin: z.string().nullable() }).nullable(),
	worktreePresent: z.boolean(),
	stateSince: z.string().nullable(),
});

export const AutoRunListSchema = z.object({
	schemaVersion: z.literal(1),
	filter: z.object({ live: z.boolean(), since: z.string() }),
	runs: z.array(AutoRunSchema),
});

const AutoRunAgentSchema = z.object({
	agent: z.string(),
	role: z.string(),
	alive: z.boolean(),
	exitedAt: z.string().nullable(),
	lastEntryAt: z.string().nullable(),
	lastOutputAt: z.string().nullable(),
	lastMessages: z.array(z.object({ at: z.string(), text: z.string() })),
	sessionLog: z.string().nullable(),
	screen: z.object({ cols: z.number(), rows: z.number() }),
});

const AutoRunPhaseTurnSchema = z.object({
	id: z.string(),
	agent: z.string(),
	role: z.string().nullable(),
	round: z.number().nullable(),
	startedAt: z.string(),
	endedAt: z.string().nullable(),
	entryCount: z.number(),
	summary: z.string().nullable(),
});

const AutoRunPhaseSchema = z.object({
	name: z.string().nullable(),
	startedAt: z.string().nullable(),
	endedAt: z.string().nullable(),
	outcome: z.string().nullable(),
	turns: z.array(AutoRunPhaseTurnSchema),
});

// One shape for every kind, so that a kind added by a newer whisper still parses.
const AutoRunHistorySchema = z.object({
	kind: z.string(),
	at: z.string(),
	reason: z.string().nullable().optional(),
	message: z.string().nullable().optional(),
	number: z.number().nullable().optional(),
	origin: z.string().nullable().optional(),
});

export const AutoRunShowSchema = z.object({
	schemaVersion: z.literal(1),
	run: AutoRunSchema,
	agents: z.array(AutoRunAgentSchema),
	phases: z.array(AutoRunPhaseSchema),
	history: z.array(AutoRunHistorySchema),
});

const AutoRunEntrySchema = z.object({
	at: z.string(),
	actor: z.string(),
	kind: z.string(),
	text: z.string(),
});

export const AutoRunTurnPageSchema = z.object({
	schemaVersion: z.literal(1),
	turnId: z.string(),
	entries: z.array(AutoRunEntrySchema),
	nextCursor: z.string().nullable(),
});

export type AutoRun = z.infer<typeof AutoRunSchema>;
export type AutoRunShow = z.infer<typeof AutoRunShowSchema>;
export type AutoRunEntry = z.infer<typeof AutoRunEntrySchema>;
