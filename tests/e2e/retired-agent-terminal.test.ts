/**
 * A terminal that 2.0.0 saved for the removed ezio agent must reopen as a bare
 * shell, on restore and on restart, while another agent's resume command saved
 * on the same terminal keeps working.
 *
 * $SHELL is a stub that logs every line typed into the terminal and runs none
 * of them. The assertions see exactly what the app sent, and a regression can
 * never start a real agent on the machine running the suite.
 */
import {
	test,
	expect,
	_electron as electron,
	type ElectronApplication,
	type Page,
} from "@playwright/test";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createTestRepo, type TestRepo } from "./fixtures/create-test-repo";
import { closeApp } from "./fixtures/close-app";
import type { PersistedWorkspaceStateV2 } from "../../shared/models/persisted-workspace-state";

const SHELL_STARTED = "<shell started>";
const RESUME_COMMAND = "claude --resume e2e-retired-marker";

let app: ElectronApplication | undefined;
let page: Page;
let testRepo: TestRepo;
let dir: string;
let statePath: string;
let typedLog: string;
let stubShell: string;
let baseState: string;

async function launch(): Promise<void> {
	app = await electron.launch({
		args: ["out/main/index.js"],
		env: {
			...process.env,
			SHELL: stubShell,
			AI14ALL_E2E: "1",
			AI14ALL_E2E_PICK_PATH: testRepo.repoPath,
			AI14ALL_WORKSPACE_STATE_PATH: statePath,
			AI14ALL_USER_DATA_PATH: dir,
		},
	});
	page = await app.firstWindow({ timeout: 60_000 });
}

async function close(): Promise<void> {
	await closeApp(app);
	app = undefined;
}

function seedSettings(agentResume: "auto" | "manual"): void {
	writeFileSync(
		join(dir, "settings.json"),
		JSON.stringify({
			version: 1,
			agentResume,
			restorePreference: "alwaysRestore",
		}),
	);
}

function savedProcesses(state: PersistedWorkspaceStateV2) {
	return state.workspaces.flatMap((w) =>
		w.snapshot.worktreeSessions.flatMap((s) => s.processSessions),
	);
}

/** Relaunch with the saved terminal holding this command and resume command. */
async function reopenWith(saved: {
	command: string;
	resumeCommand: string | null;
	agentResume: "auto" | "manual";
}): Promise<void> {
	const state = JSON.parse(baseState) as PersistedWorkspaceStateV2;
	const processes = savedProcesses(state);
	expect(processes).toHaveLength(1);
	processes[0]!.command = saved.command;
	processes[0]!.resumeCommand = saved.resumeCommand;
	writeFileSync(statePath, JSON.stringify(state));
	seedSettings(saved.agentResume);
	rmSync(typedLog, { force: true });
	await launch();
}

function typedLines(): string[] {
	if (!existsSync(typedLog)) return [];
	return readFileSync(typedLog, "utf8").split("\n").filter(Boolean);
}

function slotSessionId(): Promise<string | null> {
	return page
		.locator('[data-testid="slot-0"] [data-terminal-session-id]')
		.getAttribute("data-terminal-session-id", { timeout: 60_000 });
}

/**
 * Type a marker once the shell runs, then check everything the shell received.
 * Input arrives in order, so anything the app typed sits before the marker.
 */
async function expectTyped(expected: string[], marker: string): Promise<void> {
	await expect.poll(typedLines, { timeout: 60_000 }).toContain(SHELL_STARTED);
	await expect(page.getByTestId("slot-badge-0")).toHaveAttribute(
		"data-status",
		"running",
		{ timeout: 15_000 },
	);
	const sessionId = await slotSessionId();
	await page.evaluate(
		([id, data]) => window.ai14all.terminals.sendInput(id!, data!),
		[sessionId, `${marker}\n`],
	);
	await expect.poll(typedLines, { timeout: 15_000 }).toContain(marker);
	expect(typedLines()).toEqual([SHELL_STARTED, ...expected, marker]);
}

async function restartSlot(): Promise<void> {
	const before = await slotSessionId();
	rmSync(typedLog, { force: true });
	await page.getByTestId("slot-restart-0").click();
	await page.getByTestId("confirm-dialog-confirm").click();
	await expect.poll(slotSessionId).not.toBe(before);
}

test.describe("saved terminal of the removed agent", () => {
	test.skip(process.platform === "win32", "the stub shell is a POSIX script");

	test.beforeAll(async () => {
		test.setTimeout(120_000);
		testRepo = createTestRepo();
		dir = realpathSync(mkdtempSync(join(tmpdir(), "ofa-retired-")));
		statePath = join(dir, "workspace-state.json");
		typedLog = join(dir, "typed.log");
		stubShell = join(dir, "stub-shell.sh");
		// Terminals start the shell with `-l` alone; anything else is the app
		// looking up a binary and goes to a real shell.
		writeFileSync(
			stubShell,
			[
				"#!/bin/sh",
				'if [ "$*" != "-l" ]; then exec /bin/sh "$@"; fi',
				`echo '${SHELL_STARTED}' >> '${typedLog}'`,
				"while IFS= read -r line; do",
				`	printf '%s\\n' "$line" >> '${typedLog}'`,
				"done",
				"",
			].join("\n"),
			{ mode: 0o755 },
		);

		// Let the app save its own state once, so every id in it is real.
		seedSettings("auto");
		await launch();
		await page.getByRole("button", { name: "Browse" }).click();
		await expect(page.locator("#repo-path")).toHaveValue(testRepo.repoPath);
		await page.getByRole("button", { name: "Load" }).click();
		await expect.poll(typedLines, { timeout: 30_000 }).toContain(SHELL_STARTED);
		await close();
		baseState = readFileSync(statePath, "utf8");
	});

	test.afterEach(close);

	test.afterAll(() => {
		rmSync(dir, { recursive: true, force: true });
		testRepo.cleanup();
	});

	for (const command of ["ezio", "whisper collab mount ezio"]) {
		test(`"${command}" is not typed again on restore or restart`, async () => {
			test.setTimeout(120_000);
			await reopenWith({ command, resumeCommand: null, agentResume: "auto" });
			await expectTyped([], "after-restore");

			await restartSlot();
			await expectTyped([], "after-restart");
		});
	}

	test("another agent's resume command is typed in auto mode", async () => {
		test.setTimeout(120_000);
		await reopenWith({
			command: "whisper collab mount ezio",
			resumeCommand: RESUME_COMMAND,
			agentResume: "auto",
		});
		await expectTyped([RESUME_COMMAND], "after-restore");
	});

	test("another agent's resume command is offered in manual mode", async () => {
		test.setTimeout(120_000);
		await reopenWith({
			command: "whisper collab mount ezio",
			resumeCommand: RESUME_COMMAND,
			agentResume: "manual",
		});
		const resume = page.getByRole("button", { name: "Resume conversation" });
		await expect(resume).toBeVisible({ timeout: 60_000 });
		await expectTyped([], "before-click");

		await resume.click();
		await expect.poll(typedLines).toContain(RESUME_COMMAND);
		expect(typedLines()).toEqual([
			SHELL_STARTED,
			"before-click",
			RESUME_COMMAND,
		]);
	});
});
