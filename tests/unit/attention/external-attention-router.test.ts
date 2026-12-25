import { describe, expect, it } from "vitest";
import type { AttentionExternalVerdictEvent } from "../../../shared/contracts/events";
import type { AgentRunState } from "../../../shared/models/agent-run-state";
import type { Repository } from "../../../shared/models/repository";
import type { Worktree } from "../../../shared/models/worktree";
import type { AttentionNotifierInput } from "../../../services/attention/attention-notifier";
import {
	ExternalAttentionRouter,
	resolveWorktreeForCwd,
	type ExternalWorktreeMatch,
} from "../../../services/attention/external-attention-router";
import type { ExternalSessionChange } from "../../../services/attention/external-session-watcher";

function change(
	key: string,
	state: AgentRunState,
	over: {
		cwd?: string | null;
		cli?: string;
		detail?: string | null;
		removed?: boolean;
		at?: number;
	} = {},
): ExternalSessionChange {
	return {
		session: {
			key,
			cli: over.cli ?? "claude",
			sessionId: key,
			cwd: over.cwd === undefined ? "/repo/wt-a/src" : over.cwd,
			transcriptPath: null,
			verdict: {
				state,
				since: over.at ?? 1,
				source: "hook",
				rule: "hook.x",
				detail: over.detail ?? null,
			},
			lastEventAt: over.at ?? 1,
			seenVia: { hook: true, transcript: false },
		},
		previous: null,
		removed: over.removed ?? false,
	};
}

function setup(
	resolve: (cwd: string) => ExternalWorktreeMatch | null = (cwd) =>
		cwd.startsWith("/repo/wt-a")
			? { workspaceId: "ws", worktreeId: "wt-a", label: "feature/a" }
			: null,
) {
	const notified: AttentionNotifierInput[] = [];
	const sent: AttentionExternalVerdictEvent[] = [];
	const lookups: string[] = [];
	let now = 1_000;
	const router = new ExternalAttentionRouter({
		resolveWorktree: async (cwd) => {
			lookups.push(cwd);
			return resolve(cwd);
		},
		notify: (input) => notified.push(input),
		sendExternalVerdict: (event) => sent.push(event),
		now: () => now,
		unresolvedRetryMs: 60_000,
	});
	return {
		router,
		notified,
		sent,
		lookups,
		tick: (ms: number) => {
			now += ms;
		},
	};
}

describe("ExternalAttentionRouter", () => {
	it("shows an external agent on the worktree its directory lies in", async () => {
		const { router, notified, sent } = setup();
		await router.handleChange(
			change("claude:s1", "waiting", { detail: "Permission needed: Bash" }),
		);
		expect(sent).toEqual([
			{
				workspaceId: "ws",
				worktreeId: "wt-a",
				adapterId: "claude",
				agentLabel: "Claude Code",
				verdict: expect.objectContaining({
					state: "waiting",
					detail: "Permission needed: Bash",
				}),
				hadTurn: true,
				sessionCount: 1,
			},
		]);
		expect(notified).toEqual([
			{
				key: "external:claude:s1",
				terminalSessionId: null,
				worktreeId: "wt-a",
				state: "waiting",
				detail: "Permission needed: Bash",
				hadTurn: true,
				agentLabel: "Claude Code",
				worktreeLabel: "feature/a",
			},
		]);
	});

	it("only notifies for a directory outside every open worktree", async () => {
		const { router, notified, sent } = setup();
		await router.handleChange(
			change("codex:t", "waiting", { cwd: "/home/me/other", cli: "codex" }),
		);
		expect(sent).toEqual([]);
		expect(notified).toHaveLength(1);
		expect(notified[0]).toMatchObject({
			key: "external:codex:t",
			worktreeId: null,
			agentLabel: "Codex",
			worktreeLabel: "other",
		});
	});

	it("looks a session's worktree up once, and retries an unmatched one later", async () => {
		const { router, lookups, tick } = setup();
		await router.handleChange(change("claude:s1", "working"));
		await router.handleChange(change("claude:s1", "waiting"));
		expect(lookups).toHaveLength(1);

		await router.handleChange(change("x:1", "working", { cwd: "/nowhere" }));
		await router.handleChange(change("x:1", "waiting", { cwd: "/nowhere" }));
		expect(lookups).toHaveLength(2);
		tick(60_000); // the workspace may have been opened since
		await router.handleChange(change("x:1", "working", { cwd: "/nowhere" }));
		expect(lookups).toHaveLength(3);
	});

	it("reports the most urgent of several agents in one worktree", async () => {
		const { router, sent } = setup();
		await router.handleChange(change("claude:a", "working", { at: 1 }));
		await router.handleChange(
			change("codex:b", "waiting", { cli: "codex", at: 2, detail: "approve?" }),
		);
		expect(sent.at(-1)).toMatchObject({
			adapterId: "codex",
			sessionCount: 2,
			verdict: { state: "waiting", detail: "approve?" },
		});
		// The waiting one is answered and finishes; the other still works.
		await router.handleChange(
			change("codex:b", "done", { cli: "codex", at: 3 }),
		);
		expect(sent.at(-1)).toMatchObject({
			adapterId: "claude",
			sessionCount: 2,
			verdict: { state: "working" },
		});
	});

	it("marks done as a finished turn only after the agent was seen working", async () => {
		const { router, sent, notified } = setup();
		await router.handleChange(change("claude:s1", "done"));
		expect(sent.at(-1)?.hadTurn).toBe(false);
		await router.handleChange(change("claude:s1", "working"));
		await router.handleChange(change("claude:s1", "done"));
		expect(sent.at(-1)).toMatchObject({
			hadTurn: true,
			verdict: { state: "done" },
		});
		expect(notified.at(-1)?.hadTurn).toBe(true);
	});

	it("withdraws when the last external agent of a worktree goes away", async () => {
		const { router, sent, notified } = setup();
		await router.handleChange(change("claude:s1", "waiting"));
		await router.handleChange(
			change("claude:s1", "waiting", { removed: true }),
		);
		expect(sent).toHaveLength(2);
		expect(sent[1]).toMatchObject({
			workspaceId: "ws",
			worktreeId: "wt-a",
			sessionCount: 0,
			verdict: { state: "unknown" },
		});
		// The notifier forgets it (badge count) through an unknown verdict.
		expect(notified.at(-1)).toMatchObject({
			key: "external:claude:s1",
			state: "unknown",
		});
		expect(router.size).toBe(0);
		// A removal of something never shown says nothing.
		await router.handleChange(change("ghost", "done", { removed: true }));
		expect(sent).toHaveLength(2);
	});

	it("does not repeat an unchanged worktree state", async () => {
		const { router, sent } = setup();
		await router.handleChange(change("claude:s1", "working"));
		await router.handleChange(change("claude:s1", "working"));
		expect(sent).toHaveLength(1);
	});

	it("replays a workspace's external agents to a reloaded renderer", async () => {
		const { router, sent } = setup();
		await router.handleChange(change("claude:s1", "waiting"));
		router.replay("other-workspace");
		expect(sent).toHaveLength(1);
		router.replay("ws");
		expect(sent).toHaveLength(2);
		expect(sent[1]).toEqual(sent[0]);
	});

	it("withdraws everything when the detector is switched off, and drops lookups in flight", async () => {
		let release: (m: ExternalWorktreeMatch | null) => void = () => {};
		const notified: AttentionNotifierInput[] = [];
		const sent: AttentionExternalVerdictEvent[] = [];
		const match = { workspaceId: "ws", worktreeId: "wt-a", label: "a" };
		let slow = false;
		const router = new ExternalAttentionRouter({
			resolveWorktree: (): Promise<ExternalWorktreeMatch | null> =>
				slow
					? new Promise((resolve) => {
							release = resolve;
						})
					: Promise.resolve(match),
			notify: (input) => notified.push(input),
			sendExternalVerdict: (event) => sent.push(event),
		});
		await router.handleChange(change("claude:s1", "waiting"));
		slow = true;
		const pending = router.handleChange(change("claude:s2", "waiting"));
		await Promise.resolve();
		router.withdrawAll();
		expect(sent.at(-1)).toMatchObject({ verdict: { state: "unknown" } });
		expect(notified.at(-1)).toMatchObject({
			key: "external:claude:s1",
			state: "unknown",
		});
		const before = { sent: sent.length, notified: notified.length };
		release(match);
		await pending;
		expect({ sent: sent.length, notified: notified.length }).toEqual(before);
		expect(router.size).toBe(0);
	});

	it("writes each verdict to the diagnostics log", async () => {
		const logged: unknown[] = [];
		const router = new ExternalAttentionRouter({
			resolveWorktree: async () => null,
			notify: () => {},
			sendExternalVerdict: () => {},
			log: (e) => logged.push(e),
			now: () => 5,
		});
		await router.handleChange(change("claude:s1", "waiting"));
		expect(logged).toEqual([
			{
				type: "detector",
				ts: 5,
				worktreeId: null,
				terminalSessionId: null,
				provider: "claude",
				adapter: "claude",
				state: "waiting",
				source: "hook",
				rule: "hook.x",
				detail: null,
			},
		]);
	});
});

describe("resolveWorktreeForCwd", () => {
	const repo = (id: string, rootPath: string) =>
		({ id, rootPath }) as Repository;
	const wt = (id: string, path: string, branchName = id): Worktree => ({
		id,
		repositoryId: "r",
		branchName,
		path,
		label: id,
		isMain: false,
	});
	const deps = {
		listWorkspaces: () => [
			{ workspaceId: "ws-1", repository: repo("r1", "/code/app") },
			{ workspaceId: "ws-2", repository: repo("r2", "/code/lib") },
			{ workspaceId: "ws-3", repository: repo("r3", "/gone") },
		],
		listWorktrees: async (r: Repository) => {
			if (r.id === "r1") {
				return [
					wt("main", "/code/app", "main"),
					wt("feat", "/code/app/.worktrees/feat", "feature/x"),
				];
			}
			if (r.id === "r2") return [wt("lib-main", "/code/lib/")];
			throw new Error("not a git repository");
		},
	};

	it("finds the worktree that contains the directory", async () => {
		expect(await resolveWorktreeForCwd("/code/lib/src/a", deps)).toEqual({
			workspaceId: "ws-2",
			worktreeId: "lib-main",
			label: "lib-main",
		});
	});

	it("prefers the deepest worktree when they nest", async () => {
		expect(
			await resolveWorktreeForCwd("/code/app/.worktrees/feat/pkg/", deps),
		).toEqual({ workspaceId: "ws-1", worktreeId: "feat", label: "feature/x" });
		expect(await resolveWorktreeForCwd("/code/app", deps)).toMatchObject({
			worktreeId: "main",
		});
	});

	it("matches whole path segments only, and survives a broken repository", async () => {
		expect(await resolveWorktreeForCwd("/code/application", deps)).toBeNull();
		expect(await resolveWorktreeForCwd("/gone/x", deps)).toBeNull();
	});
});
