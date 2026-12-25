import type { AgentRunState } from "../../shared/models/agent-run-state.js";

// Desktop notifications + badge for the attention detector (spec
// docs/superpowers/specs/2026-12-25-attention-detector-design.md §6).
//
// Everything that decides WHETHER to notify is pure and lives here; the
// Electron calls (Notification, app.setBadgeCount, window focus) are injected
// by thin main wiring.

export type NotifiableState = "waiting" | "failed" | "done";

export type AttentionNotifierSettings = {
	notifications: boolean;
	sound: boolean;
	notifyWaiting: boolean;
	notifyFailed: boolean;
	notifyDone: boolean;
};

/** What the notifier needs to know about one verdict change. */
export type AttentionNotifierInput = {
	key: string;
	terminalSessionId: string | null;
	worktreeId: string | null;
	state: AgentRunState;
	detail: string | null;
	/** False for an agent that has only ever sat at its first prompt. */
	hadTurn: boolean;
	agentLabel: string;
	/** Branch / worktree name, when known. */
	worktreeLabel: string | null;
};

export type AttentionViewContext = {
	windowFocused: boolean;
	/** Terminal sessions currently on screen in the app window. */
	visibleTerminalSessionIds: ReadonlySet<string>;
	/**
	 * Worktrees where a multi-agent workflow is running: only the workflow may
	 * raise "needs you" there (2026-07-05 suppression spec, D1).
	 */
	suppressedWorktreeIds: ReadonlySet<string>;
};

export type AttentionNotification = {
	key: string;
	terminalSessionId: string | null;
	state: NotifiableState;
	title: string;
	body: string;
	silent: boolean;
};

/** Per-session memory: the state last seen, and whether it was announced. */
export type NotifierSessionMemory = {
	state: AgentRunState;
	worktreeId: string | null;
};

export type NotificationDecision = {
	notification: AttentionNotification | null;
	/** Why nothing was shown; "shown" when something was. For tests/logs. */
	reason:
		| "shown"
		| "same-state"
		| "not-notifiable"
		| "disabled"
		| "state-off"
		| "workflow-suppressed"
		| "in-view"
		| "no-turn";
};

function isNotifiable(state: AgentRunState): state is NotifiableState {
	return state === "waiting" || state === "failed" || state === "done";
}

function stateEnabled(
	state: NotifiableState,
	settings: AttentionNotifierSettings,
): boolean {
	if (state === "waiting") return settings.notifyWaiting;
	if (state === "failed") return settings.notifyFailed;
	return settings.notifyDone;
}

const TITLE_VERB: Record<NotifiableState, string> = {
	waiting: "needs you",
	failed: "failed",
	done: "is done",
};

const DEFAULT_BODY: Record<NotifiableState, string> = {
	waiting: "Waiting for your answer.",
	failed: "The agent stopped on an error.",
	done: "The agent finished its turn.",
};

const MAX_BODY_CHARS = 240;

export function formatNotification(
	input: AttentionNotifierInput,
	state: NotifiableState,
	silent: boolean,
): AttentionNotification {
	const where = input.worktreeLabel ? ` — ${input.worktreeLabel}` : "";
	const detail = input.detail?.replace(/\s+/g, " ").trim() ?? "";
	const body =
		detail.length === 0
			? DEFAULT_BODY[state]
			: detail.length > MAX_BODY_CHARS
				? `${detail.slice(0, MAX_BODY_CHARS - 1)}…`
				: detail;
	return {
		key: input.key,
		terminalSessionId: input.terminalSessionId,
		state,
		title: `${input.agentLabel} ${TITLE_VERB[state]}${where}`,
		body,
		silent,
	};
}

/**
 * Decide whether one verdict change produces a notification.
 *
 * One notification per ENTRY into a notifiable state: `previous` is the state
 * this session was in before, so a repeat of the same state (detail refresh,
 * re-emit) never notifies, and the state has to be left before it can fire
 * again. An entry that is not announced (window focused on that session,
 * workflow running, toggle off) is not announced later either — it re-arms
 * like any other, by leaving the state.
 */
export function decideNotification(
	previous: AgentRunState | undefined,
	input: AttentionNotifierInput,
	settings: AttentionNotifierSettings,
	view: AttentionViewContext,
): NotificationDecision {
	const none = (reason: NotificationDecision["reason"]) => ({
		notification: null,
		reason,
	});
	if (!isNotifiable(input.state)) return none("not-notifiable");
	if (previous === input.state) return none("same-state");
	if (!settings.notifications) return none("disabled");
	if (!stateEnabled(input.state, settings)) return none("state-off");
	// "Done" before any turn ran is an agent at its first prompt.
	if (input.state === "done" && !input.hadTurn) return none("no-turn");
	if (
		input.worktreeId !== null &&
		view.suppressedWorktreeIds.has(input.worktreeId)
	) {
		return none("workflow-suppressed");
	}
	if (
		view.windowFocused &&
		input.terminalSessionId !== null &&
		view.visibleTerminalSessionIds.has(input.terminalSessionId)
	) {
		return none("in-view");
	}
	return {
		notification: formatNotification(input, input.state, !settings.sound),
		reason: "shown",
	};
}

/** Sessions waiting on the user, minus those a running workflow speaks for. */
export function countWaiting(
	sessions: Iterable<NotifierSessionMemory>,
	suppressedWorktreeIds: ReadonlySet<string>,
): number {
	let n = 0;
	for (const s of sessions) {
		if (s.state !== "waiting") continue;
		if (s.worktreeId !== null && suppressedWorktreeIds.has(s.worktreeId)) {
			continue;
		}
		n++;
	}
	return n;
}

export type AttentionNotifierDeps = {
	getSettings(): AttentionNotifierSettings;
	isWindowFocused(): boolean;
	show(notification: AttentionNotification): void;
	setBadgeCount(count: number): void;
};

/**
 * Stateful shell around the pure decisions: remembers each session's last
 * state (the de-duplication memory), the view context the renderer last
 * published, and keeps the badge equal to the number of waiting sessions.
 */
export class AttentionNotifier {
	private readonly sessions = new Map<string, NotifierSessionMemory>();
	private visible: ReadonlySet<string> = new Set();
	private suppressed: ReadonlySet<string> = new Set();
	private badge = 0;

	constructor(private readonly deps: AttentionNotifierDeps) {}

	handleVerdict(input: AttentionNotifierInput): NotificationDecision {
		const previous = this.sessions.get(input.key)?.state;
		if (input.state === "unknown") {
			// The detector withdrew (untracked, switched off): forget the session.
			this.sessions.delete(input.key);
		} else {
			this.sessions.set(input.key, {
				state: input.state,
				worktreeId: input.worktreeId,
			});
		}
		const decision = decideNotification(
			previous,
			input,
			this.deps.getSettings(),
			{
				windowFocused: this.deps.isWindowFocused(),
				visibleTerminalSessionIds: this.visible,
				suppressedWorktreeIds: this.suppressed,
			},
		);
		if (decision.notification) this.deps.show(decision.notification);
		this.refreshBadge();
		return decision;
	}

	setViewContext(context: {
		visibleTerminalSessionIds: readonly string[];
		suppressedWorktreeIds: readonly string[];
	}): void {
		this.visible = new Set(context.visibleTerminalSessionIds);
		this.suppressed = new Set(context.suppressedWorktreeIds);
		this.refreshBadge();
	}

	/** Drop a session without a verdict (e.g. its pty is gone). */
	forget(key: string): void {
		if (this.sessions.delete(key)) this.refreshBadge();
	}

	waitingCount(): number {
		return countWaiting(this.sessions.values(), this.suppressed);
	}

	private refreshBadge(): void {
		const next = this.waitingCount();
		if (next === this.badge) return;
		this.badge = next;
		this.deps.setBadgeCount(next);
	}
}
