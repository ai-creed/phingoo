// The shadow service over real mirrors and transcript files, on a virtual clock.
import { appendFileSync, existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type Mock, vi } from "vitest";
import { virtualClock } from "../../../../scripts/attention-eval/lib/virtual-clock.js";
import { PtyMirror } from "../../../../services/pty-inspect/pty-mirror.js";
import type { CaptureRecord } from "../../../../services/attention/shadow/capture-store.js";
import { AttentionShadowService } from "../../../../services/attention/shadow/shadow-service.js";
import type {
	AttentionProvider,
	ScreenFrame,
} from "../../../../services/attention/types.js";
import {
	CLAUDE_ID,
	CODEX_ID,
	claudeReply,
	claudeUser,
	codexEvent,
	codexMeta,
	codexTurn,
	jsonl,
	ms,
} from "../transcript/lines.js";
import { reads } from "./pending-reads.js";

export const WORKTREE = "wt-1";
export const T1 = "term-1";
export const T2 = "term-2";
export const IDS = { claude: CLAUDE_ID, codex: CODEX_ID };
export const RESUME = {
	claude: `claude --resume ${CLAUDE_ID}`,
	codex: `codex resume ${CODEX_ID}`,
};

/** What draws `frame` on a terminal of its size. */
export function drawing(frame: ScreenFrame): string {
	const title = frame.title === null ? "" : `\x1b]0;${frame.title}\x07`;
	const cursor = `\x1b[${frame.cursorRow + 1};${frame.cursorCol + 1}H`;
	return `\x1bc${title}${frame.lines.join("\r\n")}${cursor}`;
}

/** What adds `frame` under the `before` that is on the screen, row for row. */
export function drawingBelow(before: ScreenFrame, frame: ScreenFrame): string {
	const top = before.lines.join("\n").trimEnd().split("\n").length;
	const lines = frame.lines.join("\r\n").trimEnd();
	return `\x1b[${top + 1};1H${lines}\x1b[${top + frame.cursorRow + 1};${frame.cursorCol + 1}H`;
}

type Listed = {
	id: string;
	workspaceId: string;
	worktreeId: string;
	status: "running" | "exited";
};

const iso = (at: number) => new Date(at).toISOString();

export function shadow(o: { random?: () => number } = {}) {
	const home = mkdtempSync(join(tmpdir(), "sh-"));
	const clock = virtualClock(ms(0));
	const records: CaptureRecord[] = [];
	const sessions = new Map<string, Listed>();
	const mirrors = new Map<string, PtyMirror>();
	const stop: Mock<() => void> = vi.fn();
	const store = {
		append: (r: CaptureRecord) => {
			records.push(r);
		},
		stop,
	};
	/** Like the terminal service, it can also hand a mirror over for good. */
	const source = {
		getMirror: (id: string) => mirrors.get(id),
		takeMirror: vi.fn((id: string) => mirrors.get(id)),
		listSessions: () => [...sessions.values()],
	};
	const service = new AttentionShadowService({
		store,
		home,
		clock,
		random: o.random ?? (() => 0.5),
	});
	service.attachTerminals(source);

	async function settle() {
		do {
			await Promise.all([...mirrors.values()].map((m) => m.drained()));
			await new Promise((resolve) => setImmediate(resolve));
		} while (reads.pending > 0);
		await new Promise((resolve) => setImmediate(resolve));
	}

	async function advance(duration: number) {
		const end = clock.now() + duration;
		for (;;) {
			await settle();
			if (clock.now() >= end) return;
			clock.advanceTo(Math.min(clock.now() + 10, end));
		}
	}

	function open(id: string = T1, worktreeId: string = WORKTREE) {
		sessions.set(id, {
			id,
			workspaceId: "ws-1",
			worktreeId,
			status: "running",
		});
		const mirror = new PtyMirror({ cols: 120, rows: 40 });
		mirrors.set(id, mirror);
		service.noteTerminalCreated(id);
		return mirror;
	}

	function publish(
		id: string = T1,
		provider: string | null = "claude",
		extra: { worktreeId?: string; agentDetected?: boolean } = {},
	) {
		service.noteAgent({
			worktreeId: sessions.get(id)?.worktreeId ?? WORKTREE,
			terminalSessionId: id,
			provider,
			agentDetected: true,
			...extra,
		});
	}

	function write(id: string, data: string) {
		mirrors.get(id)?.write(data);
		service.noteActivity(id);
	}

	/** Draws the screen and lets it settle. */
	async function show(frame: ScreenFrame, id: string = T1) {
		mirrors.get(id)?.resize(frame.cols, frame.rows);
		write(id, drawing(frame));
		await advance(1_000);
	}

	/** Sends a registration; calling the result says that the app took it. */
	function send(
		id: string = T1,
		provider: AttentionProvider = "claude",
		extra: {
			worktreeId?: string;
			provider?: string;
			resumeCommand?: string;
		} = {},
	) {
		return service.registrationSent({
			worktreeId: WORKTREE,
			terminalSessionId: id,
			provider,
			resumeCommand: RESUME[provider],
			...extra,
		});
	}
	const register = (...sent: Parameters<typeof send>) => send(...sent)();

	function exit(id: string = T1) {
		const listed = sessions.get(id);
		if (listed) listed.status = "exited";
		service.noteTerminalExit(id);
		sessions.delete(id);
		mirrors.delete(id);
	}

	const claudeFile = join(home, ".claude/projects/-repo", `${CLAUDE_ID}.jsonl`);
	const codexFile = join(
		home,
		".codex/sessions/2026/12/01",
		`rollout-2026-12-01T10-00-00-${CODEX_ID}.jsonl`,
	);
	function append(file: string, ...lines: object[]) {
		mkdirSync(dirname(file), { recursive: true });
		appendFileSync(file, jsonl(...lines));
	}

	let prompts = 0;
	/** The conversation's transcript, written at the clock's time. */
	const claude = {
		file: claudeFile,
		prompt(text = "Go.", at: number = clock.now()) {
			const id = `u${++prompts}`;
			append(claudeFile, {
				...claudeUser(id, null, 0, text),
				timestamp: iso(at),
			});
			return id;
		},
		call(prompt: string, state: string, at: number = clock.now()) {
			const callId = `call-${++prompts}`;
			append(claudeFile, {
				...claudeReply(`${callId}-r`, prompt, 0, "tool_use", {
					type: "tool_use",
					id: callId,
					name: "mcp__phingoo__report_session_status",
					input: { state },
				}),
				timestamp: iso(at),
			});
		},
		reply(
			prompt: string,
			text: string,
			extra: object = {},
			at: number = clock.now(),
		) {
			append(claudeFile, {
				...claudeReply(
					`${prompt}-end`,
					prompt,
					0,
					"end_turn",
					{ type: "text", text },
					extra,
				),
				timestamp: iso(at),
			});
		},
		apiError(prompt: string, at?: number) {
			claude.reply(prompt, "API Error", { isApiErrorMessage: true }, at);
		},
	};

	function codexReply(text: string) {
		const turn = `t${++prompts}`;
		const now = { timestamp: iso(clock.now()) };
		append(
			codexFile,
			...(existsSync(codexFile) ? [] : [codexMeta()]),
			{ ...codexTurn(0, "task_started", turn), ...now },
			{ ...codexEvent(0, "token_count"), ...now },
			{
				...codexTurn(0, "task_complete", turn, { last_agent_message: text }),
				...now,
			},
		);
	}

	const of = <T extends CaptureRecord["type"]>(type: T) =>
		records.filter(
			(r): r is Extract<CaptureRecord, { type: T }> => r.type === type,
		);
	const candidates = (id: string = T1) =>
		of("candidate").filter((r) => r.terminalSessionId === id);
	const latest = (id: string = T1) => candidates(id).at(-1);
	const snapshots = (reason: "transition" | "disagreement" | "random") =>
		of("snapshot").filter((r) => r.reason === reason);

	/** Sends an agent's self-report and waits out the lookup. */
	async function report(state: string, worktreeId: string = WORKTREE) {
		service.noteReportedEvent({
			type: "mcp",
			ts: clock.now(),
			worktreeId,
			state,
		});
		await advance(2_500);
		return of("report").at(-1)!;
	}

	return {
		home,
		clock,
		records,
		sessions,
		mirrors,
		store,
		stop,
		source,
		service,
		settle,
		advance,
		open,
		publish,
		write,
		show,
		send,
		register,
		exit,
		claude,
		codexReply,
		of,
		candidates,
		latest,
		snapshots,
		report,
	};
}

export type Shadow = ReturnType<typeof shadow>;
