import type {
	AttentionSyncContext,
	AttentionVerdictEvent,
} from "../../shared/contracts/events.js";
import type { AttentionSettings } from "../../shared/models/persisted-settings.js";
import type { AttentionLogEvent } from "../diagnostics/agent-attention-logger.js";
import type {
	AttentionDetectorService,
	AttentionVerdictChange,
} from "./attention-detector-service.js";
import type { AttentionNotifier } from "./attention-notifier.js";
import { adapterById } from "./detector/index.js";

// Glue between the detector service and everything that consumes its
// verdicts: the renderer (push event), the desktop notifier and the
// diagnostics log. Also applies what the renderer publishes back — which
// terminal sessions are agents, what is on screen, where a workflow runs.
// Electron-agnostic; main supplies the transport callbacks.

export type AttentionCoordinatorDeps = {
	detector: AttentionDetectorService;
	notifier: AttentionNotifier;
	/** Working directory of a live terminal session, or null. */
	getSessionCwd(terminalSessionId: string): string | null;
	/** Push one verdict to the renderer. */
	sendVerdict(event: AttentionVerdictEvent): void;
	log?(event: AttentionLogEvent): void;
	now?: () => number;
};

const PROVIDER_LABELS: Record<string, string> = {
	claude: "Claude Code",
	codex: "Codex",
	cursor: "Cursor",
	antigravity: "Antigravity",
};

function basename(path: string): string {
	const parts = path.split(/[/\\]+/).filter((p) => p !== "");
	return parts[parts.length - 1] ?? path;
}

export function agentDisplayLabel(
	adapterId: string,
	provider: string | null,
): string {
	const adapter = adapterById(adapterId);
	if (adapter) return adapter.label;
	if (provider && PROVIDER_LABELS[provider]) return PROVIDER_LABELS[provider];
	return "Agent";
}

export class AttentionCoordinator {
	private readonly deps: AttentionCoordinatorDeps;
	private readonly now: () => number;
	/** terminalSessionId -> owning workspaceId, as last published. */
	private readonly workspaceBySession = new Map<string, string>();
	private worktreeLabels: Record<string, string> = {};
	private readonly offVerdict: () => void;

	constructor(deps: AttentionCoordinatorDeps) {
		this.deps = deps;
		this.now = deps.now ?? (() => Date.now());
		this.offVerdict = deps.detector.onVerdict((c) => this.handleVerdict(c));
	}

	/** Settings changed (or were first read). */
	applySettings(settings: Pick<AttentionSettings, "detector">): void {
		this.deps.detector.setEnabled(settings.detector === "screen");
	}

	/** One renderer snapshot for one workspace (ids only; see AGENTS.md). */
	applyContext(context: AttentionSyncContext): void {
		const { detector, notifier } = this.deps;
		this.worktreeLabels = {
			...this.worktreeLabels,
			...context.worktreeLabels,
		};
		const seen = new Set<string>();
		for (const agent of context.agents) {
			seen.add(agent.terminalSessionId);
			this.workspaceBySession.set(agent.terminalSessionId, context.workspaceId);
			detector.track({
				terminalSessionId: agent.terminalSessionId,
				command: agent.command,
				label: agent.label,
				provider: agent.provider,
				worktreeId: agent.worktreeId,
				cwd: this.deps.getSessionCwd(agent.terminalSessionId),
			});
		}
		// The snapshot is authoritative for ITS workspace only: other
		// workspaces' agents keep running (and keep being watched) while they
		// are not the one in view.
		for (const [sessionId, workspaceId] of this.workspaceBySession) {
			if (workspaceId !== context.workspaceId || seen.has(sessionId)) continue;
			this.workspaceBySession.delete(sessionId);
			detector.untrack(sessionId);
		}
		// A renderer that just (re)loaded has no detector state: replay it.
		if (context.resync) {
			for (const sessionId of seen) {
				const snapshot = detector.snapshot(sessionId);
				if (!snapshot || snapshot.verdict.state === "unknown") continue;
				this.deps.sendVerdict({
					terminalSessionId: sessionId,
					adapterId: snapshot.adapterId,
					verdict: snapshot.verdict,
					hadTurn: snapshot.hadTurn,
				});
			}
		}
		notifier.setViewContext({
			visibleTerminalSessionIds: context.visibleTerminalSessionIds,
			suppressedWorktreeIds: context.suppressedWorktreeIds,
		});
	}

	/** The pty exited: the detector emits its lifecycle verdict and forgets. */
	noteExit(terminalSessionId: string, exitCode: number | null): void {
		this.deps.detector.noteExit(terminalSessionId, exitCode);
		this.workspaceBySession.delete(terminalSessionId);
		this.deps.notifier.forget(terminalSessionId);
	}

	dispose(): void {
		this.offVerdict();
	}

	private handleVerdict(change: AttentionVerdictChange): void {
		const { verdict } = change;
		this.deps.log?.({
			type: "detector",
			ts: this.now(),
			worktreeId: change.worktreeId,
			terminalSessionId: change.terminalSessionId,
			provider: change.provider,
			adapter: change.adapterId,
			state: verdict.state,
			source: verdict.source,
			rule: verdict.rule,
			detail: verdict.detail,
		});
		if (change.terminalSessionId !== null) {
			this.deps.sendVerdict({
				terminalSessionId: change.terminalSessionId,
				adapterId: change.adapterId,
				verdict,
				hadTurn: change.hadTurn,
			});
		}
		const worktreeLabel =
			(change.worktreeId !== null
				? this.worktreeLabels[change.worktreeId]
				: undefined) ?? (change.cwd ? basename(change.cwd) : null);
		this.deps.notifier.handleVerdict({
			key: change.key,
			terminalSessionId: change.terminalSessionId,
			worktreeId: change.worktreeId,
			state: verdict.state,
			detail: verdict.detail,
			hadTurn: change.hadTurn,
			agentLabel: agentDisplayLabel(change.adapterId, change.provider),
			worktreeLabel,
		});
	}
}
