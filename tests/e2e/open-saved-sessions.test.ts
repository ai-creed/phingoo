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
import {
	addWorkspaceByPath,
	selectSession,
	sessionNav,
} from "./helpers/companion";
import { git, moveRepo } from "./helpers/repo-git";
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

const addByPath = (repo: TestRepo) => addWorkspaceByPath(page, repo.repoPath);

/** In the inline editor. Resolves to its text. */
async function openReadme() {
	await ensureReviewRailOpen(page);
	await page.getByRole("tab", { name: "Files" }).click();
	await page
		.locator(".shell-list__item--tree")
		.filter({ hasText: /^README\.md/ })
		.click();
	await page.getByRole("button", { name: "Source" }).click();
	const text = page.locator(".monaco-editor .view-lines").first();
	await expect(text).toContainText("Test Repo");
	return text;
}

const dirtyBar = () => page.getByTestId("editor-dirty-bar");
const question = () => page.getByRole("heading", { name: /unsaved changes/i });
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

test("an unsaved edit goes along when its repository has moved, and is saved there", async () => {
	await launch("activeOnly");
	const text = await openReadme();
	await text.click();
	await page.keyboard.type("typed-before");
	await expect(dirtyBar()).toBeVisible();

	const oldPath = repoA.repoPath;
	repoA = moveRepo(repoA);
	const { repoPath: movedPath } = repoA;
	await addByPath(repoA);
	await expect(mainOf(repoA)).toHaveAttribute("data-selected", "true");
	await expect(question()).toHaveCount(0);
	await expect(text).toContainText("typed-before");

	git(movedPath, "worktree", "add", "-b", "added", ".worktrees/added");
	await page.getByRole("button", { name: "Refresh", exact: true }).click();
	for (const name of ["added", "feature-a"]) {
		await expect(
			groupOf(repoA).getByRole("button", { name, exact: true }),
		).toBeVisible();
	}
	await expect(text).toContainText("typed-before");
	// It runs on, and the main process knows it by the path it began in.
	expect(await terminalsOf(repoA)).toEqual([oldPath]);
	await dirtyBar().getByRole("button", { name: "Save" }).click();
	await expect(dirtyBar()).toHaveCount(0);
	expect(readFileSync(join(movedPath, "README.md"), "utf8")).toContain(
		"typed-before",
	);
});

test("an edit typed while a workspace loads is asked about, and a cancel keeps it on the screen", async () => {
	await launch("activeOnly");
	const text = await openReadme();

	const release = await holdLoads();
	await headerOf(repoB).click();
	await text.click();
	await page.keyboard.type("typed-meanwhile");
	await expect(dirtyBar()).toBeVisible();
	await expect(question()).toHaveCount(0);

	await release();
	await expect(question()).toBeVisible();
	await page.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(question()).toHaveCount(0);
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

test("after a reload of the window a workspace is not removed with its running terminal unless the operator says so", async () => {
	await launch("stateEagerTerminalsLazy");
	await headerOf(repoB).click();
	await expect.poll(() => terminalsOf(repoB)).toEqual([repoB.repoPath]);
	await selectSession(page, mainOf(repoA));
	// The reload finds what was saved by then.
	await expect
		.poll(
			() => {
				const saved = JSON.parse(readFileSync(statePath(), "utf8"));
				const [a, b] = saved.workspaces;
				const [main] = b.snapshot.worktreeSessions;
				return {
					showsA: saved.activeWorkspaceId === a.workspaceId,
					namesTerminal: !!main.processSessions[0].terminalSessionId,
				};
			},
			{ timeout: 15_000 },
		)
		.toEqual({ showsA: true, namesTerminal: true });

	await page.reload();
	await expect(mainOf(repoA)).toHaveAttribute("data-selected", "true", {
		timeout: 30_000,
	});
	await expect(mainOf(repoB)).toBeVisible({ timeout: 30_000 });
	expect(await terminalsOf(repoB)).toEqual([repoB.repoPath]);

	/** Clicks the button that removes B and gives what the operator is asked. */
	const removeB = async (answer: boolean) => {
		const asked = await page.evaluateHandle((confirmed) => {
			const questions: string[] = [];
			window.confirm = (question) => {
				questions.push(question ?? "");
				return confirmed;
			};
			return questions;
		}, answer);
		await groupOf(repoB)
			.getByRole("button", { name: /^Remove / })
			.click();
		await expect
			.poll(() => asked.jsonValue())
			.toEqual([expect.stringContaining("has 1 active terminal(s)")]);
	};

	await removeB(false);
	await expect(mainOf(repoB)).toBeVisible();
	expect(await terminalsOf(repoB)).toEqual([repoB.repoPath]);

	await removeB(true);
	await expect(groupOf(repoB)).toHaveCount(0);
	await expect.poll(() => terminalsOf(repoB)).toEqual([]);
	expect(await terminalsOf(repoA)).toEqual([repoA.repoPath]);
});
