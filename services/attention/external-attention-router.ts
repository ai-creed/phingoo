import type { AttentionExternalVerdictEvent } from "../../shared/contracts/events.js";
import type { AgentRunState } from "../../shared/models/agent-run-state.js";
import type { Repository } from "../../shared/models/repository.js";
import type { Worktree } from "../../shared/models/worktree.js";
import type { AttentionLogEvent } from "../diagnostics/agent-attention-logger.js";
import { agentDisplayLabel } from "./attention-coordinator.js";
import type { AttentionNotifierInput } from "./attention-notifier.js";
import type { AgentRunVerdict } from "./detector/types.js";
import type {
	ExternalSession,
	ExternalSessionChange,
} from "./external-session-watcher.js";

// What happens with the state of an agent that runs OUTSIDE the app's own
// terminals (found by the ExternalSessionWatcher through hooks/transcripts):
//
// - always: the desktop notifier and the diagnostics log, like any session;
// - when its working directory lies inside a worktree of an open workspace:
//   the renderer is told, per worktree, so that worktree session's attention
//   shows it (the same `detector` source, marked "external" there);
// - otherwise: notification only. There is no list of external agents.
//
// Electron-agnostic; main supplies the transport and the worktree lookup.

export type ExternalWorktreeMatch = {
	workspaceId: string;
	worktreeId: string;
	/** Branch / worktree name for notification titles. */
	label: string | null;
};

export type ExternalAttentionRouterDeps = {
	/** The worktree of an open workspace that contains `cwd`, if any. */
	resolveWorktree(cwd: string): Promise<ExternalWorktreeMatch | null>;
	/** `AttentionNotifier.handleVerdict`. */
	notify(input: AttentionNotifierInput): void;
	/** Push one worktree's external state to the renderer. */
	sendExternalVerdict(event: AttentionExternalVerdictEvent): void;
	log?(event: AttentionLogEvent): void;
	now?: () => number;
	/** How long "this directory is in no open worktree" is believed. */
	unresolvedRetryMs?: number;
};

type Entry = {
	session: ExternalSession;
	hadTurn: boolean;
	match: ExternalWorktreeMatch | null;
	/** When `match` was looked up; null = never. */
	resolvedAt: number | null;
};

/** Which of several external agents in one worktree the row should show. */
const URGENCY: Record<AgentRunState, number> = {
	waiting: 4,
	failed: 3,
	working: 2,
	done: 1,
	unknown: 0,
};

function trimTrailingSeparators(path: string): string {
	const trimmed = path.replace(/[/\\]+$/, "");
	return trimmed === "" ? path : trimmed;
}

function isInside(child: string, parent: string): boolean {
	if (child === parent) return true;
	return child.startsWith(`${parent}/`) || child.startsWith(`${parent}\\`);
}

function basename(path: string): string {
	const parts = path.split(/[/\\]+/).filter((p) => p !== "");
	return parts[parts.length - 1] ?? path;
}

/**
 * The worktree (of any registered workspace) whose directory contains `cwd`;
 * the deepest one when worktrees nest. Paths are compared as the workspace
 * registry and git report them — no filesystem access here.
 */
export async function resolveWorktreeForCwd(
	cwd: string,
	deps: {
		listWorkspaces(): { workspaceId: string; repository: Repository }[];
		listWorktrees(repository: Repository): Promise<Worktree[]>;
	},
): Promise<ExternalWorktreeMatch | null> {
	const target = trimTrailingSeparators(cwd);
	let best: ExternalWorktreeMatch | null = null;
	let bestLength = -1;
	for (const { workspaceId, repository } of deps.listWorkspaces()) {
		let worktrees: Worktree[];
		try {
			worktrees = await deps.listWorktrees(repository);
		} catch {
			continue; // repository moved or git failed: not a match
		}
		for (const worktree of worktrees) {
			const root = trimTrailingSeparators(worktree.path);
			if (!isInside(target, root) || root.length <= bestLength) continue;
			best = {
				workspaceId,
				worktreeId: worktree.id,
				label: worktree.branchName || worktree.label || null,
			};
			bestLength = root.length;
		}
	}
	return best;
}

const WITHDRAWN = (at: number): AgentRunVerdict => ({
	state: "unknown",
	since: at,
	source: "none",
	rule: "none",
	detail: null,
});

export class ExternalAttentionRouter {
	private readonly entries = new Map<string, Entry>();
	/** worktreeId -> what the renderer was last told, serialized. */
	private readonly sent = new Map<string, string>();
	private readonly workspaceByWorktree = new Map<string, string>();
	private readonly now: () => number;
	private readonly unresolvedRetryMs: number;
	private queue: Promise<void> = Promise.resolve();
	private generation = 0;

	constructor(private readonly deps: ExternalAttentionRouterDeps) {
		this.now = deps.now ?? (() => Date.now());
		this.unresolvedRetryMs = deps.unresolvedRetryMs ?? 60_000;
	}

	/** Number of external sessions currently known. */
	get size(): number {
		return this.entries.size;
	}

	/**
	 * One change from the watcher. Changes are applied strictly in arrival
	 * order (the worktree lookup is asynchronous); the returned promise
	 * settles when this one has been applied.
	 */
	handleChange(change: ExternalSessionChange): Promise<void> {
		const generation = this.generation;
		this.queue = this.queue
			.then(() => this.apply(change, generation))
			.catch(() => {});
		return this.queue;
	}

	/** A renderer (re)loaded: tell it again what runs in this workspace. */
	replay(workspaceId: string): void {
		for (const [worktreeId, owner] of this.workspaceByWorktree) {
			if (owner !== workspaceId) continue;
			this.sent.delete(worktreeId);
			this.publish(worktreeId);
		}
	}

	/** The detector was switched off: stop vouching for every session. */
	withdrawAll(): void {
		this.generation++;
		const keys = [...this.entries.keys()];
		const worktrees = new Set<string>();
		for (const key of keys) {
			const entry = this.entries.get(key);
			if (!entry) continue;
			this.entries.delete(key);
			if (entry.match) worktrees.add(entry.match.worktreeId);
			this.notifyEntry(entry, WITHDRAWN(this.now()));
		}
		for (const worktreeId of worktrees) this.publish(worktreeId);
	}

	dispose(): void {
		this.generation++;
		this.entries.clear();
		this.sent.clear();
		this.workspaceByWorktree.clear();
	}

	// ---------------------------------------------------------------------

	private async apply(
		change: ExternalSessionChange,
		generation: number,
	): Promise<void> {
		if (generation !== this.generation) return;
		const { session } = change;
		const key = session.key;
		const existing = this.entries.get(key);

		if (change.removed) {
			if (!existing) return;
			this.entries.delete(key);
			this.logVerdict(existing, WITHDRAWN(this.now()));
			this.notifyEntry(existing, WITHDRAWN(this.now()));
			if (existing.match) this.publish(existing.match.worktreeId);
			return;
		}

		const entry: Entry = existing ?? {
			session,
			hadTurn: false,
			match: null,
			resolvedAt: null,
		};
		entry.session = session;
		const state = session.verdict.state;
		if (state === "working" || state === "waiting") entry.hadTurn = true;

		const now = this.now();
		const lookupDue =
			entry.resolvedAt === null ||
			(entry.match === null &&
				now - entry.resolvedAt >= this.unresolvedRetryMs);
		if (session.cwd && lookupDue) {
			let match: ExternalWorktreeMatch | null = null;
			try {
				match = await this.deps.resolveWorktree(session.cwd);
			} catch {
				match = null;
			}
			if (generation !== this.generation) return;
			entry.match = match;
			entry.resolvedAt = this.now();
			if (match) {
				this.workspaceByWorktree.set(match.worktreeId, match.workspaceId);
			}
		}
		this.entries.set(key, entry);

		this.logVerdict(entry, session.verdict);
		this.notifyEntry(entry, session.verdict);
		if (entry.match) this.publish(entry.match.worktreeId);
	}

	private notifyEntry(entry: Entry, verdict: AgentRunVerdict): void {
		const { session } = entry;
		this.deps.notify({
			// Never collides with a terminal session id or another CLI's id.
			key: `external:${session.key}`,
			terminalSessionId: null,
			worktreeId: entry.match?.worktreeId ?? null,
			state: verdict.state,
			detail: verdict.detail,
			hadTurn: entry.hadTurn,
			agentLabel: agentDisplayLabel(session.cli, session.cli),
			worktreeLabel:
				entry.match?.label ?? (session.cwd ? basename(session.cwd) : null),
		});
	}

	private logVerdict(entry: Entry, verdict: AgentRunVerdict): void {
		this.deps.log?.({
			type: "detector",
			ts: this.now(),
			worktreeId: entry.match?.worktreeId ?? null,
			terminalSessionId: null,
			provider: entry.session.cli,
			adapter: entry.session.cli,
			state: verdict.state,
			source: verdict.source,
			rule: verdict.rule,
			detail: verdict.detail,
		});
	}

	/** Send the worktree's current external state, if it changed. */
	private publish(worktreeId: string): void {
		const workspaceId = this.workspaceByWorktree.get(worktreeId);
		if (!workspaceId) return;
		let top: Entry | null = null;
		let count = 0;
		for (const entry of this.entries.values()) {
			if (entry.match?.worktreeId !== worktreeId) continue;
			if (entry.session.verdict.state === "unknown") continue;
			count++;
			if (
				top === null ||
				URGENCY[entry.session.verdict.state] >
					URGENCY[top.session.verdict.state] ||
				(URGENCY[entry.session.verdict.state] ===
					URGENCY[top.session.verdict.state] &&
					entry.session.lastEventAt > top.session.lastEventAt)
			) {
				top = entry;
			}
		}
		const event: AttentionExternalVerdictEvent = top
			? {
					workspaceId,
					worktreeId,
					adapterId: top.session.cli,
					agentLabel: agentDisplayLabel(top.session.cli, top.session.cli),
					verdict: top.session.verdict,
					hadTurn: top.hadTurn,
					sessionCount: count,
				}
			: {
					workspaceId,
					worktreeId,
					adapterId: "",
					agentLabel: "",
					verdict: WITHDRAWN(this.now()),
					hadTurn: false,
					sessionCount: 0,
				};
		// `since` of a withdrawal is "now" and would defeat the comparison.
		const fingerprint = JSON.stringify(
			top ? event : { ...event, verdict: { state: "unknown" } },
		);
		const previous = this.sent.get(worktreeId);
		if (previous === fingerprint) return;
		// Nothing was ever shown for this worktree: no withdrawal to send.
		if (!top && previous === undefined) return;
		if (top) {
			this.sent.set(worktreeId, fingerprint);
		} else {
			this.sent.delete(worktreeId);
			this.workspaceByWorktree.delete(worktreeId);
		}
		this.deps.sendExternalVerdict(event);
	}
}
