import type { CaptureRecord } from "../../../../services/attention/shadow/capture-store";

const ts = Date.parse("2026-03-10T12:00:00Z");
const at = { ts, terminalSessionId: "t" };

/** One record of every type, with its fields in the order they are written. */
export const EVERY_RECORD: CaptureRecord[] = [
	{
		type: "candidate",
		...at,
		worktreeId: "w",
		provider: "claude",
		state: "ready",
		rule: "r",
		since: ts,
		emittedAt: ts,
		generation: 1,
		turn: 1,
	},
	{
		type: "report",
		ts,
		worktreeId: 'w "1" \\',
		state: "ready",
		attribution: { kind: "ambiguous", reason: "unbound" },
	},
	{
		type: "report",
		ts,
		worktreeId: "w",
		state: "waiting",
		attribution: {
			kind: "confirmed",
			terminalSessionId: "t",
			provider: "codex",
			conversationId: "c",
			generation: 1,
			turn: 1,
			turnStartedAt: ts,
		},
	},
	{ type: "shown", ts, worktreeId: "w", state: "ready", source: "session" },
	{
		type: "snapshot",
		...at,
		reason: "random",
		frame: {
			cols: 1,
			rows: 1,
			lines: [""],
			cursorRow: 0,
			cursorCol: 0,
			altScreen: false,
			title: null,
		},
	},
	{ type: "gap", ...at, kind: "late-wake", lateMs: 1 },
	{ type: "dropped", ts, count: 12 },
];
