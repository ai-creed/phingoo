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
import { closeApp } from "./fixtures/close-app";
import { setUpWhisperStub } from "./fixtures/whisper-stub";
import {
	addShell,
	advance,
	candidateBecomes,
	candidates,
	captures,
	createSandbox,
	launchApp,
	loadRepo,
	lookAway,
	markAgent,
	registerConversation,
	reportStatus,
	type Sandbox,
	shellReady,
	startFake,
	typedAgentCommands,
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
const cleanups: (() => void)[] = [];

test.afterEach(async () => {
	try {
		await closeApp(app);
	} finally {
		app = undefined;
		for (const cleanup of cleanups.splice(0)) cleanup();
	}
	expect(typedAgentCommands()).toEqual([]);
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
	return { repo, sandbox };
}

async function launch(sandbox: Sandbox, repo: TestRepo) {
	({ app, page } = await launchApp(sandbox, repo.repoPath));
}

/** The states the terminal's candidate has claimed, "unknown" left out. */
const claimed = (sandbox: Sandbox, id: string) =>
	candidates(sandbox, id)
		.map((r) => r.state)
		.filter((state) => state !== "unknown");

test("approval, working and ready are observed for Claude and for Codex", async () => {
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
			reply: "done",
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
		await candidateBecomes(sandbox, id, "ready");

		expect(claimed(sandbox, id)).toEqual([
			"explicit-waiting",
			"working",
			"ready",
		]);
		expect(candidates(sandbox, id).at(-1)?.rule).toBe("intent.completion");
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

/**
 * What the sidebar says of the main worktree. Recent output reads as activity for
 * a few seconds only, so that and its absence are both "quiet" here: how slow the
 * machine is must not show in what is compared.
 */
const sidebar = () =>
	worktreeCard(page, "main").evaluate((card) => {
		const lasting = (value: string | null | undefined) =>
			value === "activity" || value === "active" || value === "idle"
				? "quiet"
				: value;
		return {
			attention: lasting(
				card.querySelector("[data-attention]")?.getAttribute("data-attention"),
			),
			processes: [
				...card.querySelectorAll('[data-testid="process-state-indicator"]'),
			].map((indicator) => {
				const row = indicator.parentElement!;
				return {
					state: lasting(indicator.getAttribute("data-state")),
					badge:
						row
							.querySelector(".shell-sidebar__provider-badge")
							?.getAttribute("data-provider") ?? null,
					label: row.querySelector(".shell-sidebar__process-label")
						?.textContent,
				};
			}),
			task:
				card.querySelector('[data-testid="sidebar-task"]')?.textContent ?? null,
		};
	});

/** The sidebar once it has reached `expected`, however long that takes. */
async function checkpoint(expected: {
	attention: string;
	state: string;
	task: string | null;
}) {
	let seen: Awaited<ReturnType<typeof sidebar>> | undefined;
	await expect
		.poll(async () => {
			seen = await sidebar();
			return {
				attention: seen.attention,
				state: seen.processes[0]?.state,
				task: seen.task,
			};
		})
		.toEqual(expected);
	return seen!;
}

async function sidebarScript(shadow: boolean) {
	const { repo, sandbox } = setUp({ shadow });
	await launch(sandbox, repo);
	const id = await loadRepo(page, repo.repoPath);
	await markAgent(page, id, "claude");
	const seen = [];

	await startFake(page, sandbox, id, {
		provider: "claude",
		screens: [claude.idle, claude.waiting],
	});
	// Output of a worktree on show raises no attention.
	await lookAway(page, id, "feature-a", CLAUDE_FOOTER);
	seen.push(
		await checkpoint({ attention: "quiet", state: "quiet", task: null }),
	);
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
			state: "quiet",
			task: "Shadow task",
		}),
	);
	await reportStatus(sandbox, repo.repoPath, "ready", "Shadow task");
	seen.push(
		await checkpoint({
			attention: "ready",
			state: "quiet",
			task: "Shadow task",
		}),
	);

	if (shadow) await candidateBecomes(sandbox, id, "explicit-waiting");
	const captured = [
		sandbox.captureDir,
		join(sandbox.userDataDir, "attention-eval"),
	].filter((dir) => existsSync(dir));
	expect(captured).toEqual(shadow ? [sandbox.captureDir] : []);

	await closeApp(app);
	app = undefined;
	return seen;
}

test("the sidebar is identical with the shadow off and on", async () => {
	const off = await sidebarScript(false);
	const on = await sidebarScript(true);
	expect(on).toEqual(off);
});

test("two terminals keep separate evidence", async () => {
	const { repo, sandbox } = setUp({ shadow: true });
	await launch(sandbox, repo);
	const asking = await loadRepo(page, repo.repoPath);
	await markAgent(page, asking, "claude");
	const finished = await addShell(page);
	await markAgent(page, finished, "claude", "main", 2);

	const terminals = [
		{ id: asking, reply: "ask" as const },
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
	// Both turns are open at once, and the asking one ends first, so that the
	// newest transcript in the folder is not always the terminal's own.
	for (const { id } of terminals) {
		await advance(page, sandbox, id, claude.working);
		await candidateBecomes(sandbox, id, "working");
	}
	for (const { id } of terminals) {
		await advance(page, sandbox, id, claude.idle);
	}

	await candidateBecomes(sandbox, asking, "conversational-waiting");
	await candidateBecomes(sandbox, finished, "ready");
	const intents = (id: string) =>
		candidates(sandbox, id)
			.map((r) => r.rule)
			.filter((rule) => rule?.startsWith("intent."));
	expect(intents(asking)).toEqual(["intent.question"]);
	expect(intents(finished)).toEqual(["intent.completion"]);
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
	await closeApp(app);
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
		await shellReady(page);
		// By the rule for an exit, not by the screen going unread for long.
		await expect
			.poll(() => candidates(sandbox, id).at(-1))
			.toMatchObject({ state: "unknown", rule: `${provider}.exited` });
	}
});
