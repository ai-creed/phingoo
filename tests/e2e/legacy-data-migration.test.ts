/**
 * E2E proof that a real ai-14all data folder is migrated to Phingoo at startup
 * (legacy-data-migration spec, Task 12). Harness copied from
 * tests/e2e/settings-persistence.test.ts (electron.launch args, env seams,
 * Browse/Load workspace pick, closeApp); the sidebar workspace-group locator
 * is copied from tests/e2e/restore-all-workspaces.test.ts.
 *
 * The seed launch runs the app against `<appData>/ai-14all` through the
 * userData override, so it produces a genuine legacy folder. Every migration
 * launch then uses the e2e seam (PHINGOO_E2E_APPDATA_PATH / _HOME_PATH): the
 * app treats the temp dirs as appData and home, so nothing outside them is
 * touched, and PHINGOO_E2E_AUTO_ACK_NOTICES acknowledges set-aside notices
 * instead of opening a blocking info dialog.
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
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import { createTestRepo, type TestRepo } from "./fixtures/create-test-repo";
import { closeApp } from "./fixtures/close-app";

let app: ElectronApplication | undefined;
let page: Page;
let testRepo: TestRepo;

const isDarwin = process.platform === "darwin";

function tempDir(prefix: string): string {
	return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

async function seedLegacyData(appData: string, home: string): Promise<void> {
	app = await electron.launch({
		args: ["out/main/index.js"],
		env: {
			...process.env,
			PHINGOO_E2E: "1",
			PHINGOO_E2E_PICK_PATH: testRepo.repoPath,
			PHINGOO_USER_DATA_PATH: join(appData, "ai-14all"),
		},
	});
	page = await app.firstWindow({ timeout: 60_000 });
	await page.getByRole("button", { name: "Browse" }).click();
	await expect(page.locator("#repo-path")).toHaveValue(testRepo.repoPath);
	await page.getByRole("button", { name: "Load" }).click();
	await expect(workspaceRow()).toBeVisible({ timeout: 15_000 });
	await page.evaluate(() =>
		window.phingoo.settings.write({ restorePreference: "alwaysRestore" }),
	);
	await closeApp(app);
	app = undefined;

	mkdirSync(join(home, ".cache", "ai-14all", "code-nav"), { recursive: true });
	writeFileSync(join(home, ".cache", "ai-14all", "code-nav", "x"), "x");
	if (isDarwin) {
		mkdirSync(join(home, "Library", "Logs", "ai-14all"), { recursive: true });
		writeFileSync(join(home, "Library", "Logs", "ai-14all", "a.log"), "log");
	}
}

async function launchMigrating(appData: string, home: string): Promise<void> {
	app = await electron.launch({
		args: ["out/main/index.js"],
		env: {
			...process.env,
			PHINGOO_E2E: "1",
			PHINGOO_E2E_APPDATA_PATH: appData,
			PHINGOO_E2E_HOME_PATH: home,
			PHINGOO_E2E_AUTO_ACK_NOTICES: "1",
		},
	});
	page = await app.firstWindow({ timeout: 60_000 });
}

function workspaceRow() {
	return page
		.getByRole("navigation", { name: "Worktree sessions" })
		.getByRole("group", { name: basename(testRepo.repoPath) });
}

function setAsideFolders(appData: string): string[] {
	return readdirSync(appData).filter((name) =>
		name.startsWith("Phingoo-before-migration-"),
	);
}

function markerFile(appData: string): string {
	return join(appData, "Phingoo", "phingoo", "legacy-migration.json");
}

test.beforeEach(() => {
	testRepo = createTestRepo();
});
test.afterEach(async () => {
	if (app) await closeApp(app);
	app = undefined;
	testRepo.cleanup();
});

test("migrates the ai-14all folder, logs and cache into Phingoo and stays migrated", async () => {
	const appData = tempDir("ofa-migrate-appdata-");
	const home = tempDir("ofa-migrate-home-");
	await seedLegacyData(appData, home);
	expect(existsSync(join(appData, "ai-14all"))).toBe(true);

	await launchMigrating(appData, home);
	await expect(workspaceRow()).toBeVisible({ timeout: 30_000 });
	expect(await page.title()).toBe("Phingoo");
	expect(existsSync(join(appData, "ai-14all"))).toBe(false);
	expect(existsSync(markerFile(appData))).toBe(true);
	// Also proves Chromium created nothing outside DISPOSABLE_ENTRIES in the
	// new folder before migration ran (else it would have been set aside).
	expect(setAsideFolders(appData)).toEqual([]);
	expect(existsSync(join(home, ".cache", "ai-14all"))).toBe(false);
	if (isDarwin) {
		expect(existsSync(join(home, "Library", "Logs", "Phingoo", "a.log"))).toBe(
			true,
		);
	}
	await closeApp(app);
	app = undefined;

	await launchMigrating(appData, home);
	await expect(workspaceRow()).toBeVisible({ timeout: 30_000 });
	expect(existsSync(join(appData, "ai-14all"))).toBe(false);
	expect(setAsideFolders(appData)).toEqual([]);
});

test("sets a populated Phingoo folder aside, migrates ai-14all and acknowledges the notice", async () => {
	const appData = tempDir("ofa-migrate-appdata-");
	const home = tempDir("ofa-migrate-home-");
	await seedLegacyData(appData, home);
	mkdirSync(join(appData, "Phingoo"), { recursive: true });
	writeFileSync(join(appData, "Phingoo", "settings.json"), "{}");

	await launchMigrating(appData, home);
	await expect(workspaceRow()).toBeVisible({ timeout: 30_000 });

	const asides = setAsideFolders(appData);
	expect(asides).toHaveLength(1);
	expect(existsSync(join(appData, asides[0], "settings.json"))).toBe(true);
	expect(existsSync(join(appData, "ai-14all"))).toBe(false);

	await expect
		.poll(
			() =>
				JSON.parse(readFileSync(markerFile(appData), "utf8"))
					.noticesShown as string[],
			{ timeout: 10_000 },
		)
		.toEqual([asides[0]]);
});
