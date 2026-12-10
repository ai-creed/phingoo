/**
 * E2E proof that values saved under the old `ai14all.` localStorage keys carry
 * over to the `phingoo.` prefix on first launch of the renamed app, and that a
 * hints reset is not undone by the next launch (the migration runs once).
 */
import {
	test,
	expect,
	_electron as electron,
	type ElectronApplication,
	type Page,
} from "@playwright/test";
import { mkdtempSync, realpathSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createTestRepo, type TestRepo } from "./fixtures/create-test-repo";
import { closeApp } from "./fixtures/close-app";

let app: ElectronApplication | undefined;
let page: Page;
let testRepo: TestRepo;
let stateDir: string;
let userDataDir: string;

const launch = () =>
	electron.launch({
		args: ["out/main/index.js"],
		env: {
			...process.env,
			AI14ALL_E2E: "1",
			AI14ALL_E2E_ONBOARDING: "1",
			AI14ALL_E2E_PICK_PATH: testRepo.repoPath,
			AI14ALL_USER_DATA_PATH: userDataDir,
			AI14ALL_WORKSPACE_STATE_PATH: join(stateDir, "workspace-state.json"),
		},
	});

// Reads the value the LIVE xterm instance applied (data-terminal-font-size is
// set from term.options.fontSize in TerminalPane), same as
// settings-persistence.test.ts.
function liveTerminalFontSize(): Promise<string | null> {
	return page
		.locator('.shell-terminal-pane[aria-hidden="false"]')
		.first()
		.getAttribute("data-terminal-font-size");
}

const readKey = (key: string) =>
	page.evaluate((k) => localStorage.getItem(k), key);

test.beforeAll(() => {
	testRepo = createTestRepo();
	stateDir = realpathSync(mkdtempSync(join(tmpdir(), "ofa-legacy-")));
	userDataDir = realpathSync(mkdtempSync(join(tmpdir(), "ofa-legacy-ud-")));
});
test.afterAll(async () => {
	if (app) await closeApp(app);
	rmSync(stateDir, { recursive: true, force: true });
	rmSync(userDataDir, { recursive: true, force: true });
	testRepo.cleanup();
});

test("values saved under the old keys carry over, and a hints reset survives a restart", async () => {
	app = await launch();
	page = await app.firstWindow({ timeout: 60_000 });
	// The font size is held in settings.json (as in a 2.0.0 profile) and the
	// old localStorage key is seeded beside it; the test checks the key is
	// copied and the terminal still renders at the saved size after the
	// upgrade launch.
	await page.evaluate(() =>
		window.phingoo.settings.write({ terminalFontSize: 15 }),
	);
	await page.evaluate(() => {
		localStorage.clear();
		localStorage.setItem("ai14all.terminalFontSize", "15");
		localStorage.setItem("ai14all.onboarding.tourVersionSeen", "1");
		localStorage.setItem(
			"ai14all.onboarding.dismissedCoachmarks",
			'["sidebar"]',
		);
	});
	await closeApp(app);

	app = await launch();
	page = await app.firstWindow({ timeout: 60_000 });

	await expect.poll(() => readKey("phingoo.legacyStorageMigrated")).toBe("1");
	expect(await readKey("phingoo.terminalFontSize")).toBe("15");
	expect(await readKey("phingoo.onboarding.tourVersionSeen")).toBe("1");
	expect(await readKey("phingoo.onboarding.dismissedCoachmarks")).toBe(
		'["sidebar"]',
	);
	await expect
		.poll(
			() =>
				JSON.parse(readFileSync(join(userDataDir, "settings.json"), "utf8"))
					.terminalFontSize,
			{ timeout: 15_000 },
		)
		.toBe(15);
	await expect(page.locator('[data-testid="tour-overlay"]')).toHaveCount(0);

	// The rendered size, not only the stored one. The default is 13.
	await page.getByRole("button", { name: "Browse" }).click();
	await expect(page.locator("#repo-path")).toHaveValue(testRepo.repoPath);
	await page.getByRole("button", { name: "Load" }).click();
	await expect(
		page
			.locator(".shell-terminal-slot:not(.shell-terminal-slot--empty)")
			.first(),
	).toBeVisible({ timeout: 15_000 });
	await expect.poll(liveTerminalFontSize, { timeout: 30_000 }).toBe("15");
	await expect(page.locator('[data-testid="tour-overlay"]')).toHaveCount(0);

	// Reset hints the way the Help menu does.
	await app.evaluate(({ BrowserWindow }) =>
		BrowserWindow.getAllWindows()[0].webContents.send(
			"help/resetOnboardingHints",
		),
	);
	await expect
		.poll(() => readKey("phingoo.onboarding.dismissedCoachmarks"))
		.toBeNull();
	await closeApp(app);

	app = await launch();
	page = await app.firstWindow({ timeout: 60_000 });
	await expect.poll(() => readKey("phingoo.legacyStorageMigrated")).toBe("1");
	expect(await readKey("phingoo.onboarding.dismissedCoachmarks")).toBeNull();
	expect(await readKey("ai14all.onboarding.dismissedCoachmarks")).toBe(
		'["sidebar"]',
	);
});
