/**
 * A saved session opens when it comes on the screen: with its note and its one
 * terminal, once, and nothing opens for the sessions that are not shown. Two
 * workspaces are saved, A is on the screen, and B comes on it by its path or by
 * a click on its header. tests/unit/workspace/shown-session.test.ts covers the
 * other ways, and show-workspace.test.ts beside it unsaved edits in A.
 */
import {
	test,
	expect,
	_electron as electron,
	type ElectronApplication,
	type Page,
} from "@playwright/test";
import {
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import { closeApp } from "./fixtures/close-app";
import { createTestRepo, type TestRepo } from "./fixtures/create-test-repo";
import { selectSession, sessionNav } from "./helpers/companion";
import { git } from "./helpers/repo-git";
import { ensureReviewRailOpen } from "./helpers/review-overlay";

let app: ElectronApplication | undefined;
let page: Page;
let repoA: TestRepo;
let repoB: TestRepo;
let userDataDir: string;

const statePath = () => join(userDataDir, "workspace-state.json");

const savedSession = (worktreeId: string, note: string) => ({
	worktreeId,
	title: "",
	note,
	reviewMode: "files" as const,
	viewerMode: "file" as const,
	selectedFilePath: null,
	selectedChangedFilePath: null,
	activeProcessSessionId: `shell of ${worktreeId}`,
	nextAdHocNumber: 2,
	processSessions: [
		{
			id: `shell of ${worktreeId}`,
			origin: "adHoc" as const,
			presetId: null,
			label: "saved shell",
			command: null,
			pinned: false,
			terminalSessionId: null,
		},
	],
});

/** Saved on its main worktree. The id is the one the app gives it again. */
function savedWorkspace(repo: TestRepo, name: string) {
	const repoId = randomUUID();
	git(repo.repoPath, "config", "--local", "phingoo.repoId", repoId);
	return {
		workspaceId: `workspace:${repoId}`,
		repositoryPath: repo.repoPath,
		repoId,
		snapshot: {
			repositoryPath: repo.repoPath,
			repoId,
			selectedWorktreeId: repo.repoPath,
			commandPresets: [],
			worktreeSessions: [
				savedSession(repo.repoPath, `${name} main saved`),
				savedSession(repo.worktreePath, `${name} feature saved`),
			],
		},
	};
}

async function launch(restoreDepth: "activeOnly" | "stateEagerTerminalsLazy") {
	const workspaces = [savedWorkspace(repoA, "A"), savedWorkspace(repoB, "B")];
	writeFileSync(
		statePath(),
		JSON.stringify({
			version: 2,
			restorePreference: "alwaysRestore",
			activeWorkspaceId: workspaces[0]!.workspaceId,
			workspaceOrder: workspaces.map(({ workspaceId }) => workspaceId),
			workspaces,
		}),
	);
	writeFileSync(
		join(userDataDir, "settings.json"),
		JSON.stringify({
			version: 1,
			restorePreference: "alwaysRestore",
			restoreDepth,
		}),
	);
	app = await electron.launch({
		args: ["out/main/index.js"],
		env: {
			...process.env,
			PHINGOO_E2E: "1",
			PHINGOO_E2E_PICK_PATH: repoB.repoPath,
			PHINGOO_WORKSPACE_STATE_PATH: statePath(),
			PHINGOO_USER_DATA_PATH: userDataDir,
			// Keeps the operator's own shell setup out.
			HOME: userDataDir,
			ZDOTDIR: userDataDir,
		},
	});
	page = await app.firstWindow({ timeout: 60_000 });
	await expect(mainOf(repoA)).toHaveAttribute("data-selected", "true", {
		timeout: 30_000,
	});
	await expect.poll(() => terminalsOf(repoA)).toEqual([repoA.repoPath]);
}

const groupOf = (repo: TestRepo) =>
	sessionNav(page).getByRole("group", { name: basename(repo.repoPath) });
const mainOf = (repo: TestRepo) =>
	groupOf(repo).getByRole("button", { name: / main$/i });
const headerOf = (repo: TestRepo) =>
	groupOf(repo).getByRole("button", {
		name: basename(repo.repoPath),
		exact: true,
	});

/** A load of a workspace waits in the main process until it is released. */
async function holdLoads(): Promise<() => Promise<void>> {
	const gate = await app!.evaluateHandle(({ ipcMain }) => {
		const { _invokeHandlers: handlers } = ipcMain as unknown as {
			_invokeHandlers: Map<string, (...args: unknown[]) => unknown>;
		};
		const list = handlers.get("repository:listWorktrees")!;
		let release = () => {};
		const released = new Promise<void>((resolve) => (release = resolve));
		handlers.set("repository:listWorktrees", async (...args) => {
			await released;
			return list(...args);
		});
		return { release };
	});
	return () => gate.evaluate(({ release }) => release());
}

/** The worktree of each terminal that runs in a workspace. */
const terminalsOf = (repo: TestRepo) =>
	page.evaluate(async (path) => {
		const { workspaceId } = await window.phingoo.workspace.openRepository(path);
		const terminals = await window.phingoo.terminals.list(workspaceId);
		return terminals.map(({ worktreeId }) => worktreeId);
	}, repo.repoPath);

async function addByPath(repo: TestRepo) {
	await page
		.getByRole("button", { name: "Load workspace", exact: true })
		.click();
	await page.getByRole("button", { name: "Browse" }).click();
	const path = page.locator("#load-workspace-path");
	await expect(path).toHaveValue(repo.repoPath);
	await page.getByRole("button", { name: "Load", exact: true }).click();
	await expect(path).toHaveCount(0);
}

const note = () => page.getByRole("textbox", { name: /session note/i });

async function openNote() {
	await page.getByRole("button", { name: /open note/i }).click();
}

async function closeNote() {
	await page.keyboard.press("Escape");
	await expect(note()).toHaveCount(0);
}

test.beforeEach(() => {
	repoA = createTestRepo();
	repoB = createTestRepo();
	userDataDir = realpathSync(mkdtempSync(join(tmpdir(), "ofa-opensaved-")));
});

test.afterEach(async () => {
	await closeApp(app);
	app = undefined;
	rmSync(userDataDir, { recursive: true, force: true });
	repoA.cleanup();
	repoB.cleanup();
});

test("a saved workspace added by its path has its note and one terminal, and keeps what is typed", async () => {
	await launch("activeOnly");
	await expect(groupOf(repoB)).toContainText(
		"Open this workspace to load its worktree sessions.",
	);

	await addByPath(repoB);
	await expect(mainOf(repoB)).toHaveAttribute("data-selected", "true");
	await openNote();
	await expect(note()).toHaveValue("B main saved");
	await expect.poll(() => terminalsOf(repoB)).toEqual([repoB.repoPath]);

	await note().fill("typed since");
	await closeNote();
	await selectSession(page, mainOf(repoA));
	await addByPath(repoB);
	await expect(mainOf(repoB)).toHaveAttribute("data-selected", "true");
	await openNote();
	await expect(note()).toHaveValue("typed since");

	await expect
		.poll(() => readFileSync(statePath(), "utf8"), { timeout: 15_000 })
		.toContain("typed since");
	const saved = readFileSync(statePath(), "utf8");
	expect(saved).toContain("B feature saved");
	expect(saved).toContain("A feature saved");
	expect(await terminalsOf(repoB)).toEqual([repoB.repoPath]);
});

test("an edit typed while a workspace loads is asked about, and a cancel keeps it on the screen", async () => {
	await launch("activeOnly");
	await ensureReviewRailOpen(page);
	await page.getByRole("tab", { name: "Files" }).click();
	await page
		.locator(".shell-list__item--tree")
		.filter({ hasText: /^README\.md/ })
		.click();
	await page.getByRole("button", { name: "Source" }).click();
	const text = page.locator(".monaco-editor .view-lines").first();
	await expect(text).toContainText("Test Repo");
	const question = page.getByRole("heading", { name: /unsaved changes/i });

	const release = await holdLoads();
	await headerOf(repoB).click();
	await text.click();
	await page.keyboard.type("typed-meanwhile");
	await expect(page.getByTestId("editor-dirty-bar")).toBeVisible();
	await expect(question).toHaveCount(0);

	await release();
	await expect(question).toBeVisible();
	await page.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(question).toHaveCount(0);
	await expect(mainOf(repoB)).toHaveAttribute("data-selected", "false");
	await expect(mainOf(repoA)).toHaveAttribute("data-selected", "true");
	await expect(text).toContainText("typed-meanwhile");
	expect(await terminalsOf(repoB)).toEqual([]);

	await headerOf(repoB).click();
	await page.getByRole("button", { name: "Discard", exact: true }).click();
	await expect(mainOf(repoB)).toHaveAttribute("data-selected", "true");
	await expect.poll(() => terminalsOf(repoB)).toEqual([repoB.repoPath]);
	expect(readFileSync(join(repoA.repoPath, "README.md"), "utf8")).toBe(
		"# Test Repo\n",
	);
});

test("a click on the header of a loaded workspace opens the session it shows, and nothing else", async () => {
	await launch("stateEagerTerminalsLazy");
	await expect(mainOf(repoB)).toBeVisible({ timeout: 30_000 });
	expect(await terminalsOf(repoB)).toEqual([]);

	await headerOf(repoB).click();
	await expect(mainOf(repoB)).toHaveAttribute("data-selected", "true");
	await openNote();
	await expect(note()).toHaveValue("B main saved");
	await expect.poll(() => terminalsOf(repoB)).toEqual([repoB.repoPath]);

	// Its row used to restore the session once more.
	await note().fill("typed since");
	await closeNote();
	await selectSession(page, mainOf(repoB));
	await openNote();
	await expect(note()).toHaveValue("typed since");
	expect(await terminalsOf(repoB)).toEqual([repoB.repoPath]);
	expect(await terminalsOf(repoA)).toEqual([repoA.repoPath]);
});
