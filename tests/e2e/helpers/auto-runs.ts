/** The built app against the whisper stub's auto-runs, and its runs tab. */
import {
	expect,
	_electron as electron,
	type ElectronApplication,
	type Page,
} from "@playwright/test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AutoRun } from "../../../shared/models/auto-run";
import {
	makeList,
	makeRun,
	makeShow,
	makeTurnPage,
} from "../../unit/plugins/helpers/make-auto-run-json";
import { closeApp } from "../fixtures/close-app";
import { createTestRepo, type TestRepo } from "../fixtures/create-test-repo";
import {
	setUpWhisperStub,
	type StubAutoRuns,
	type WhisperStubEnv,
} from "../fixtures/whisper-stub";
import {
	mainSessionButton,
	selectSession,
	sessionNav,
	visibleTerminalSessionId,
} from "./companion";

const NEW_WHISPER = "0.25.0";

export type Harness = {
	repo: TestRepo;
	stub: WhisperStubEnv;
	home: string;
	app?: ElectronApplication;
	page: Page;
};

export function setUp(
	options: { enabled?: boolean; engineVersion?: string | null } = {},
): Harness {
	const { enabled = true, engineVersion = NEW_WHISPER } = options;
	const stub = setUpWhisperStub({
		enabled,
		engineVersion: engineVersion ?? undefined,
	});
	stub.writeFixture({ schemaVersion: 6 });
	return {
		repo: createTestRepo(),
		stub,
		home: realpathSync(mkdtempSync(join(tmpdir(), "ofa-ar-home-"))),
		page: undefined as unknown as Page,
	};
}

export async function launch(
	h: Harness,
	extraEnv: Record<string, string> = {},
): Promise<void> {
	h.app = await electron.launch({
		args: ["out/main/index.js"],
		env: {
			...process.env,
			...h.stub.env,
			PHINGOO_E2E_PICK_PATH: h.repo.repoPath,
			// Keeps the operator's own shell setup and agent folders out.
			HOME: h.home,
			ZDOTDIR: h.home,
			...extraEnv,
			PHINGOO_E2E: "1",
		},
	});
	h.page = await h.app.firstWindow({ timeout: 60_000 });
}

export async function tearDown(h: Harness): Promise<void> {
	await closeApp(h.app);
	rmSync(h.stub.userDataDir, { recursive: true, force: true });
	rmSync(h.stub.stateRoot, { recursive: true, force: true });
	rmSync(h.home, { recursive: true, force: true });
	h.repo.cleanup();
}

/** Loads the repository and waits for the main worktree's terminal. */
export async function openRepo({ page, repo }: Harness): Promise<string> {
	await page.getByRole("button", { name: "Browse" }).click();
	await expect(page.locator("#repo-path")).toHaveValue(repo.repoPath);
	await page.getByRole("button", { name: "Load" }).click();
	await selectSession(page, mainSessionButton(page));
	return visibleTerminalSessionId(page);
}

export const runId = (suffix: string) => `ar_20261209170705_${suffix}`;

/** A run on `worktree` of `repo` that no terminal started or supervises. */
export function runIn(
	repo: TestRepo,
	over: Partial<AutoRun> & Pick<AutoRun, "id" | "name">,
): AutoRun {
	return makeRun({
		repoRoot: repo.repoPath,
		worktree: repo.worktreePath,
		supervisor: null,
		startedBy: null,
		...over,
	});
}

export function answers(
	runs: AutoRun[],
	over: Omit<StubAutoRuns, "list"> = {},
): StubAutoRuns {
	return {
		list: makeList(runs),
		shows: Object.fromEntries(runs.map((run) => [run.id, makeShow(run)])),
		turns: { "t-1|": makeTurnPage("t-1", []) },
		...over,
	};
}

export const dashboard = (page: Page) => page.getByTestId("insights-dashboard");
export const boardRow = (page: Page, id: string) =>
	dashboard(page).locator(`[data-run-id="${id}"]`);
export const autoRunRow = (page: Page, name: string) =>
	sessionNav(page).getByRole("button", {
		name: new RegExp(`^auto-run ${name}`),
	});

export async function showRunsTab(page: Page): Promise<void> {
	await dashboard(page)
		.getByRole("button", { name: /^runs\d*$/ })
		.click();
}

export async function openRunsTab(page: Page): Promise<void> {
	if ((await dashboard(page).count()) === 0) {
		await page.getByTestId("insights-entry-button").click();
	}
	await showRunsTab(page);
}

export async function closeInsights(page: Page): Promise<void> {
	if ((await dashboard(page).count()) > 0) {
		await dashboard(page).getByTitle("Close").click();
	}
	await expect(dashboard(page)).toHaveCount(0);
}

/** A list the stub changed reaches an open runs tab within one 10 s poll. */
export async function expectBoard(page: Page, ids: string[]): Promise<void> {
	await expect
		.poll(
			() =>
				dashboard(page)
					.locator("[data-run-id]")
					.evaluateAll((rows) =>
						rows.map((row) => row.getAttribute("data-run-id")).sort(),
					),
			{ timeout: 20_000 },
		)
		.toEqual([...ids].sort());
}
