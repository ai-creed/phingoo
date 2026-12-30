/**
 * E2E for the attention shadow: a development build writes down what a candidate
 * detector would say about the terminals, and changes nothing the user sees. The
 * agents are fakes that draw recorded Claude Code and Codex screens; see
 * helpers/attention-shadow.ts for what keeps the real ones from being run.
 */
import {
	test,
	expect,
	type ElectronApplication,
	type Page,
} from "@playwright/test";
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { basename, join } from "node:path";
import { createTestRepo, type TestRepo } from "./fixtures/create-test-repo";
import { createSecondTestRepo } from "./fixtures/create-second-test-repo";
import { setUpWhisperStub } from "./fixtures/whisper-stub";
import {
	addShell,
	advance,
	candidateBecomes,
	candidates,
	captures,
	closeSandboxApp,
	createSandbox,
	launchApp,
	loadRepo,
	lookAway,
	markAgent,
	registerConversation,
	reportStatus,
	type Sandbox,
	shellAnswers,
	shellReady,
	startFake,
	worktreeButton,
	worktreeCard,
	worktreeNav,
} from "./helpers/attention-shadow";

const SCREENS = {
	claude: {
		waiting: "2-1-352-waiting-hook-permissionrequest-edit",
		working: "2-1-301-working-hook-precompact",
		idle: "2-1-352-idle-draft",
		exited: "2-1-301-exited",
	},
	codex: {
		waiting: "approval-command-0.172.0",
		working: "working-thinking-0.172.0",
		idle: "idle-composer-0.172.0",
		exited: "exited-0.172.0",
	},
};
const { claude } = SCREENS;
/** Text of the mode footer on Claude's idle screen. */
const CLAUDE_FOOTER = "shift+tab to cycle";

let app: ElectronApplication | undefined;
let page: Page;
let running: Sandbox;
const sandboxes: Sandbox[] = [];
const cleanups: (() => void)[] = [];

async function close() {
	const closing = app;
	app = undefined;
	if (closing) await closeSandboxApp(closing, running);
}

test.afterEach(async () => {
	try {
		await close();
		// Neither the app nor its shells ran a CLI they found by name.
		expect(sandboxes.flatMap((sandbox) => sandbox.agentStarts())).toEqual([]);
	} finally {
		sandboxes.length = 0;
		for (const cleanup of cleanups.splice(0)) cleanup();
	}
});

test.describe.configure({ timeout: 180_000 });

function setUp(options: Parameters<typeof createSandbox>[0]): {
	repo: TestRepo;
	sandbox: Sandbox;
} {
	const repo = createTestRepo();
	cleanups.push(repo.cleanup);
	const sandbox = createSandbox(options);
	cleanups.push(sandbox.remove);
	sandboxes.push(sandbox);
	return { repo, sandbox };
}

async function launch(sandbox: Sandbox, repo: TestRepo) {
	running = sandbox;
	({ app, page } = await launchApp(sandbox, repo.repoPath));
}

/** The states the terminal's candidate has claimed, "unknown" left out. */
const claimed = (sandbox: Sandbox, id: string) =>
	candidates(sandbox, id)
		.map((r) => r.state)
		.filter((state) => state !== "unknown");

async function expectCompletedReply(sandbox: Sandbox, id: string) {
	await expect
		.poll(() => candidates(sandbox, id).at(-1), { timeout: 20_000 })
		.toMatchObject({
			state: "unknown",
			rule: "reply.completed",
		});
}

test("Settings starts evaluation on a live terminal, remembers it and stops capture immediately", async () => {
	const { repo, sandbox } = setUp({ shadow: false });
	async function settings() {
		await page.getByRole("button", { name: "Settings", exact: true }).click();
		return page
			.getByTestId("settings-dialog")
			.getByLabel("Attention detection evaluation");
	}
	await launch(sandbox, repo);
	const id = await loadRepo(page, repo.repoPath);
	await markAgent(page, id, "claude");
	await startFake(page, sandbox, id, {
		provider: "claude",
		screens: [claude.waiting],
	});
	expect(existsSync(sandbox.captureDir)).toBe(false);
	const toggle = await settings();
	await expect(toggle).not.toBeChecked();
	await toggle.click();
	await expect(toggle).toBeChecked();
	await expect(toggle).toBeEnabled();
	await candidateBecomes(sandbox, id, "explicit-waiting");
	await close();

	await launch(sandbox, repo);
	const next = await shellReady(page, id);
	await markAgent(page, next, "claude");
	await startFake(page, sandbox, next, {
		provider: "claude",
		screens: [claude.working, claude.waiting],
	});
	await candidateBecomes(sandbox, next, "working");
	const saved = await settings();
	await expect(saved).toBeChecked();
	await saved.click();
	await expect(saved).not.toBeChecked();
	await expect(saved).toBeEnabled();
	await page.keyboard.press("Escape");
	const before = captures(sandbox);
	await advance(page, sandbox, next, claude.waiting);
	await reportStatus(sandbox, repo.repoPath, "ready", "After opt-out");
	await close();
	expect(captures(sandbox)).toEqual(before);
});

test("Claude and Codex detect approval and work and leave reply intent unknown", async () => {
	const { repo, sandbox } = setUp({ shadow: true });
	await launch(sandbox, repo);
	const first = await loadRepo(page, repo.repoPath);
	// Transcripts are read below os.homedir(): it has to be the sandbox's.
	expect(
		await app!.evaluate(() => process.getBuiltinModule("node:os").homedir()),
	).toBe(sandbox.home);

	for (const provider of ["claude", "codex"] as const) {
		const id = provider === "claude" ? first : await addShell(page);
		const screens = SCREENS[provider];
		const conversation = randomUUID();
		await markAgent(page, id, provider);
		await startFake(page, sandbox, id, {
			provider,
			screens: [screens.waiting, screens.working, screens.idle],
			conversation,
			reply: provider === "claude" ? "ask" : "done",
		});
		await candidateBecomes(sandbox, id, "explicit-waiting");
		await registerConversation(
			sandbox,
			repo.repoPath,
			id,
			provider,
			conversation,
		);
		await advance(page, sandbox, id, screens.working);
		await candidateBecomes(sandbox, id, "working");
		await advance(page, sandbox, id, screens.idle);
		await expectCompletedReply(sandbox, id);
		expect(claimed(sandbox, id)).toEqual(["explicit-waiting", "working"]);
	}

	await reportStatus(sandbox, repo.repoPath, "ready", "Shadow task");
	await expect
		.poll(() => [...new Set(captures(sandbox).map((r) => r.type))])
		.toEqual(
			expect.arrayContaining(["candidate", "report", "shown", "snapshot"]),
		);

	const mode = (path: string) => statSync(path).mode & 0o777;
	expect(mode(sandbox.captureDir)).toBe(0o700);
	for (const name of readdirSync(sandbox.captureDir)) {
		expect(mode(join(sandbox.captureDir, name)), name).toBe(0o600);
	}
});

/** What the sidebar says of the main worktree. */
const sidebar = () =>
	worktreeCard(page, "main").evaluate((card) => ({
		attention: card
			.querySelector("[data-attention]")
			?.getAttribute("data-attention"),
		processes: [
			...card.querySelectorAll('[data-testid="process-state-indicator"]'),
		].map((indicator) => {
			const row = indicator.parentElement!;
			return {
				state: indicator.getAttribute("data-state"),
				badge:
					row
						.querySelector(".shell-sidebar__provider-badge")
						?.getAttribute("data-provider") ?? null,
				label: row.querySelector(".shell-sidebar__process-label")?.textContent,
			};
		}),
		task:
			card.querySelector('[data-testid="sidebar-task"]')?.textContent ?? null,
	}));

/**
 * The sidebar once it has reached `expected`. Output makes a process "active"
 * for ten seconds, so "idle" is what it comes to rest on: how slow the machine is
 * must not show in what is compared.
 */
async function checkpoint(expected: {
	attention: string;
	state: "actionRequired" | "idle";
	task: string | null;
}) {
	let seen: Awaited<ReturnType<typeof sidebar>> | undefined;
	await expect
		.poll(
			async () => {
				seen = await sidebar();
				return {
					attention: seen.attention,
					state: seen.processes[0]?.state,
					task: seen.task,
				};
			},
			{ timeout: 30_000 },
		)
		.toEqual(expected);
	return seen!;
}

/**
 * The sidebar at rest, after a window in which a verdict of the candidate, had it
 * reached the app, would have shown. That window cannot be waited out by a
 * condition: the claim is that nothing changes.
 */
async function unchanged() {
	await page.waitForTimeout(3_000);
	return checkpoint({
		attention: "ready",
		state: "idle",
		task: "Shadow task",
	});
}

async function sidebarScript(shadow: boolean) {
	const { repo, sandbox } = setUp({ shadow });
	await launch(sandbox, repo);
	const id = await loadRepo(page, repo.repoPath);
	await markAgent(page, id, "claude");
	const seen = [];

	await startFake(page, sandbox, id, {
		provider: "claude",
		screens: [claude.idle, claude.waiting, claude.working, claude.waiting],
	});
	// Output of a worktree on show raises no attention.
	await lookAway(page, id, "feature-a", CLAUDE_FOOTER);
	// The app's own patterns raise this wait, from the dialog's text.
	await advance(page, sandbox, id, claude.waiting);
	seen.push(
		await checkpoint({
			attention: "actionRequired",
			state: "actionRequired",
			task: null,
		}),
	);
	// A report takes over from what the app read in the output.
	await reportStatus(sandbox, repo.repoPath, "waiting", "Shadow task");
	seen.push(
		await checkpoint({
			attention: "actionRequired",
			state: "idle",
			task: "Shadow task",
		}),
	);
	await reportStatus(sandbox, repo.repoPath, "ready", "Shadow task");
	seen.push(
		await checkpoint({
			attention: "ready",
			state: "idle",
			task: "Shadow task",
		}),
	);

	// The candidate speaks a while after the screen it reads, so the sidebar is
	// compared again once it has, for a wait and then for work.
	if (shadow) await candidateBecomes(sandbox, id, "explicit-waiting");
	seen.push(await unchanged());
	await advance(page, sandbox, id, claude.working);
	if (shadow) await candidateBecomes(sandbox, id, "working");
	seen.push(await unchanged());
	// The reports above may have hidden the first wait, so there is another one
	// with no report after it.
	await advance(page, sandbox, id, claude.waiting);
	if (shadow) await candidateBecomes(sandbox, id, "explicit-waiting");
	seen.push(await unchanged());

	const captured = [
		sandbox.captureDir,
		join(sandbox.userDataDir, "attention-eval"),
	].filter((dir) => existsSync(dir));
	expect(captured).toEqual(shadow ? [sandbox.captureDir] : []);

	await close();
	return seen;
}

test("the sidebar is identical with the shadow off and on", async () => {
	// Two whole runs of the app, a minute of which is waiting for it to rest.
	test.setTimeout(240_000);
	const off = await sidebarScript(false);
	const on = await sidebarScript(true);
	expect(on).toEqual(off);
});

test("two terminals keep separate evidence", async () => {
	const { repo, sandbox } = setUp({ shadow: true });
	await launch(sandbox, repo);
	const failing = await loadRepo(page, repo.repoPath);
	await markAgent(page, failing, "claude");
	const finished = await addShell(page);
	await markAgent(page, finished, "claude", "main", 2);

	const terminals = [
		{ id: failing, reply: "error" as const },
		{ id: finished, reply: "done" as const },
	];
	for (const { id, reply } of terminals) {
		const conversation = randomUUID();
		await startFake(page, sandbox, id, {
			provider: "claude",
			screens: [claude.idle, claude.working, claude.idle],
			conversation,
			reply,
		});
		await registerConversation(
			sandbox,
			repo.repoPath,
			id,
			"claude",
			conversation,
		);
		await candidateBecomes(sandbox, id, "idle");
	}
	// Both turns are open at once, and the failing one ends first, so that the
	// newest transcript in the folder is not always the terminal's own.
	for (const { id } of terminals) {
		await advance(page, sandbox, id, claude.working);
		await candidateBecomes(sandbox, id, "working");
	}
	for (const { id } of terminals) {
		await advance(page, sandbox, id, claude.idle);
	}

	await candidateBecomes(sandbox, failing, "failed");
	expect(candidates(sandbox, failing).at(-1)?.rule).toBe("reply.api-error");
	await expectCompletedReply(sandbox, finished);
	expect(claimed(sandbox, finished)).toEqual(["idle", "working"]);
});

test("a workspace switch keeps the candidate", async () => {
	const { repo, sandbox } = setUp({ shadow: true });
	const other = createSecondTestRepo();
	cleanups.push(other.cleanup);
	await launch(sandbox, repo);
	const id = await loadRepo(page, repo.repoPath);
	await markAgent(page, id, "claude");
	await startFake(page, sandbox, id, {
		provider: "claude",
		screens: [claude.waiting, claude.working],
	});
	await candidateBecomes(sandbox, id, "explicit-waiting");

	await page.getByRole("button", { name: "Load workspace" }).click();
	await page.getByLabel("Repository path").fill(other.repoPath);
	await page.getByRole("button", { name: "Load" }).click();
	const workspace = (path: string) =>
		worktreeNav(page).getByRole("group", { name: basename(path) });
	await expect(workspace(other.repoPath)).toHaveAttribute(
		"data-active-workspace",
		"true",
		{ timeout: 30_000 },
	);
	await shellReady(page, id);
	await workspace(repo.repoPath)
		.getByRole("button", { name: / main$/i })
		.click();
	await expect(workspace(repo.repoPath)).toHaveAttribute(
		"data-active-workspace",
		"true",
	);

	await advance(page, sandbox, id, claude.working);
	await candidateBecomes(sandbox, id, "working");
	// Nothing came between the wait and the work, not even an "unknown".
	expect(candidates(sandbox, id).map((r) => r.state)).toEqual([
		"explicit-waiting",
		"working",
	]);
});

test("a workflow stays the only voice with the shadow on", async () => {
	const whisper = setUpWhisperStub({ enabled: true });
	cleanups.push(() => {
		rmSync(whisper.userDataDir, { recursive: true, force: true });
		rmSync(whisper.stateRoot, { recursive: true, force: true });
	});
	const { repo, sandbox } = setUp({
		shadow: true,
		userDataDir: whisper.userDataDir,
		env: whisper.env,
	});
	// In the future, so the daemon counts as alive for the whole test.
	const heartbeat = new Date(Date.now() + 5 * 60_000).toISOString();
	whisper.writeFixture({
		schemaVersion: 6,
		collabs: [
			{ collab_id: "c1", workspace_root: repo.worktreePath, status: "active" },
		],
		daemons: [{ collab_id: "c1", last_heartbeat_at: heartbeat }],
		workflows: [
			{
				workflow_id: "wf1",
				collab_id: "c1",
				status: "running",
				current_phase_index: 0,
			},
		],
		phases: [
			{
				phase_run_id: "pr1",
				workflow_id: "wf1",
				phase_index: 0,
				phase_name: "implementation",
				chain_id: "ch1",
			},
		],
		chains: [{ chain_id: "ch1", collab_id: "c1" }],
	});
	await launch(sandbox, repo);
	const id = await loadRepo(page, repo.repoPath, "feature-a");
	const status = worktreeNav(page).locator(".workflow-row__status");
	await expect(status).toHaveAttribute("data-status", "running", {
		timeout: 30_000,
	});

	await markAgent(page, id, "claude", "feature-a");
	await startFake(page, sandbox, id, {
		provider: "claude",
		screens: [claude.idle, claude.waiting],
	});
	await lookAway(page, id, "main", CLAUDE_FOOTER);
	await advance(page, sandbox, id, claude.waiting);
	await candidateBecomes(sandbox, id, "explicit-waiting");

	// Proving that nothing happens needs a window of time: long enough for a
	// wrongly raised wait to reach the sidebar.
	await page.waitForTimeout(5_000);
	await expect(status).toHaveAttribute("data-status", "running");
	await expect(worktreeButton(page, "feature-a")).not.toHaveAttribute(
		"data-attention",
		"actionRequired",
	);
});

test("an app restart starts clean", async () => {
	const { repo, sandbox } = setUp({ shadow: true });
	await launch(sandbox, repo);
	const before = await loadRepo(page, repo.repoPath);
	await markAgent(page, before, "claude");
	await startFake(page, sandbox, before, {
		provider: "claude",
		screens: [claude.waiting],
	});
	await candidateBecomes(sandbox, before, "explicit-waiting");
	await close();
	const oldRecords = candidates(sandbox, before);

	await launch(sandbox, repo);
	const after = await shellReady(page, before);
	expect(after).not.toBe(before);
	// A shell that has shown no agent has no candidate at all.
	expect(candidates(sandbox, after)).toEqual([]);

	await markAgent(page, after, "claude");
	await startFake(page, sandbox, after, {
		provider: "claude",
		screens: [claude.working],
	});
	await candidateBecomes(sandbox, after, "working");
	expect(claimed(sandbox, after)).toEqual(["working"]);
	expect(candidates(sandbox, before)).toEqual(oldRecords);
});

test("leaving to the shell withdraws the wait", async () => {
	const { repo, sandbox } = setUp({ shadow: true });
	await launch(sandbox, repo);
	const first = await loadRepo(page, repo.repoPath);

	for (const provider of ["claude", "codex"] as const) {
		const id = provider === "claude" ? first : await addShell(page);
		const screens = SCREENS[provider];
		await markAgent(page, id, provider);
		await startFake(page, sandbox, id, {
			provider,
			screens: [screens.waiting, screens.exited],
		});
		await candidateBecomes(sandbox, id, "explicit-waiting");
		await advance(page, sandbox, id, screens.exited);
		await candidateBecomes(sandbox, id, "unknown");
		await advance(page, sandbox, id, "left");
		await shellAnswers(page, id);
		// By the rule for an exit, not by the screen going unread for long.
		await expect
			.poll(() => candidates(sandbox, id).at(-1))
			.toMatchObject({ state: "unknown", rule: `${provider}.exited` });
	}
});
