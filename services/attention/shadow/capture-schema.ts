// What one line of a capture file may hold, for the store, which removes only
// files that begin with such a line, and for whoever reads them.
import { z } from "zod";
import type { CaptureRecord } from "./capture-store.js";

/** Every string a report may print: no spaces and no slashes. */
const word = z.string().regex(/^[\w.:-]{1,64}$/);
const provider = z.enum(["claude", "codex"]);
const at = { ts: z.number() };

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
		state: z.enum([
			...["actionRequired", "ready", "active", "idle", "exited", "none"],
		] as const),
		source: z.enum(["session", "process", "none"]),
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

/** A record as it is read back, with its states by name. */
export type Stored<T extends CaptureRecord["type"]> = Extract<
	z.infer<typeof RECORD>,
	{ type: T }
>;

/** `null` for a value that the store does not write. */
export function captureRecordOf(value: unknown): CaptureRecord | null {
	return RECORD.safeParse(value).data ?? null;
}
