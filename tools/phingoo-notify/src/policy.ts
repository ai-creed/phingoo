import type { AgentRunState } from "../../../shared/models/agent-run-state.js";
import {
	decideNotification,
	type AttentionNotifierSettings,
} from "../../../services/attention/attention-notifier.js";
import type { Notice } from "./os-notify.js";

// The standalone notifier uses the app's own notification policy
// (`decideNotification`): one notice per ENTRY into waiting / failed / done,
// and no "done" for an agent that has only sat at its first prompt.

export type NoticeSettings = {
	waiting: boolean;
	failed: boolean;
	done: boolean;
};

export const DEFAULT_NOTICE_SETTINGS: NoticeSettings = {
	waiting: true,
	failed: true,
	done: true,
};

export class NoticePolicy {
	private previous: AgentRunState | undefined;
	private hadTurn = false;

	constructor(
		private readonly key: string,
		private readonly agentLabel: string,
		private readonly where: string | null,
		private readonly settings: NoticeSettings = DEFAULT_NOTICE_SETTINGS,
	) {}

	/** Feed every verdict; returns the notice to raise, if any. */
	next(state: AgentRunState, detail: string | null): Notice | null {
		if (state === "working") this.hadTurn = true;
		const settings: AttentionNotifierSettings = {
			notifications: true,
			sound: true,
			notifyWaiting: this.settings.waiting,
			notifyFailed: this.settings.failed,
			notifyDone: this.settings.done,
		};
		const decision = decideNotification(
			this.previous,
			{
				key: this.key,
				terminalSessionId: null,
				worktreeId: null,
				state,
				detail,
				hadTurn: this.hadTurn,
				agentLabel: this.agentLabel,
				worktreeLabel: this.where,
			},
			settings,
			{
				windowFocused: false,
				visibleTerminalSessionIds: new Set(),
				suppressedWorktreeIds: new Set(),
			},
		);
		this.previous = state;
		const n = decision.notification;
		return n ? { state: n.state, title: n.title, body: n.body } : null;
	}
}
