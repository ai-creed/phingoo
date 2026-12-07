import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserWindow } from "electron";
import {
	cleanupHome,
	migrateLegacyDataAtStartup,
	showMigrationNotices,
} from "../../../electron/main/migrate-legacy-data";
import {
	type MigrationDeps,
	runLegacyMigration,
} from "../../../services/platform/legacy-migration/legacy-data-migration";
import {
	isLegacyAppRunning,
	processStartTime,
} from "../../../services/platform/legacy-migration/legacy-app-probe";
import {
	moveLegacyLogs,
	removeLegacyCodeNavCache,
} from "../../../services/platform/legacy-migration/post-migration-cleanup";
import { acknowledgeNotices } from "../../../services/platform/legacy-migration/set-aside-notices";

vi.mock(
	"../../../services/platform/legacy-migration/legacy-data-migration",
	() => ({ runLegacyMigration: vi.fn() }),
);
vi.mock("../../../services/platform/legacy-migration/legacy-app-probe", () => ({
	isLegacyAppRunning: vi.fn(() => false),
	processStartTime: vi.fn(() => "Sat Dec  6 10:00:00 2026"),
}));
vi.mock(
	"../../../services/platform/legacy-migration/post-migration-cleanup",
	() => ({ moveLegacyLogs: vi.fn(), removeLegacyCodeNavCache: vi.fn() }),
);
vi.mock(
	"../../../services/platform/legacy-migration/set-aside-notices",
	() => ({
		acknowledgeNotices: vi.fn(),
	}),
);

const mockRun = vi.mocked(runLegacyMigration);

function fakeApp(isPackaged: boolean) {
	const setPath = vi.fn();
	const setAppLogsPath = vi.fn();
	return {
		app: {
			isPackaged,
			setPath,
			setAppLogsPath,
			getPath: vi.fn((name: string) =>
				name === "appData" ? "/real/appData" : `/real/${name}`,
			),
		},
		setPath,
		setAppLogsPath,
	};
}

function start(env: NodeJS.ProcessEnv, isPackaged = true) {
	const { app, setPath, setAppLogsPath } = fakeApp(isPackaged);
	const outcome = migrateLegacyDataAtStartup({
		app,
		env,
		platform: "darwin",
		homedir: "/real/home",
		log: () => {},
	});
	return { outcome, setPath, setAppLogsPath };
}

function lastDeps(): MigrationDeps {
	return mockRun.mock.calls[0][1];
}

const SEAM = { AI14ALL_E2E: "1", AI14ALL_E2E_APPDATA_PATH: "/tmp/appdata" };

beforeEach(() => {
	vi.clearAllMocks();
	mockRun.mockReturnValue({ kind: "proceed", notices: [] });
});

describe("cleanupHome", () => {
	it("returns the seam home under the seam", () => {
		expect(
			cleanupHome({
				env: { ...SEAM, AI14ALL_E2E_HOME_PATH: "/tmp/h" },
				isPackaged: false,
				realHome: "/real/home",
			}),
		).toBe("/tmp/h");
	});

	it("returns null under the seam without a seam home, even when packaged", () => {
		expect(
			cleanupHome({ env: SEAM, isPackaged: true, realHome: "/real/home" }),
		).toBeNull();
	});

	it("returns the real home for a packaged run without seam", () => {
		expect(
			cleanupHome({ env: {}, isPackaged: true, realHome: "/real/home" }),
		).toBe("/real/home");
	});

	it("returns null for an unpackaged run without seam", () => {
		expect(
			cleanupHome({ env: {}, isPackaged: false, realHome: "/real/home" }),
		).toBeNull();
	});

	it("returns null when a userData override is set", () => {
		expect(
			cleanupHome({
				env: { PHINGOO_USER_DATA_PATH: "/x" },
				isPackaged: true,
				realHome: "/real/home",
			}),
		).toBeNull();
	});
});

describe("migrateLegacyDataAtStartup", () => {
	describe("refuses seam paths on the real data", () => {
		it.each([
			["the real appData", { AI14ALL_E2E_APPDATA_PATH: "/real/appData" }],
			["a folder inside it", { AI14ALL_E2E_APPDATA_PATH: "/real/appData/x" }],
			[
				"a two-dot-named folder inside it",
				{ AI14ALL_E2E_APPDATA_PATH: "/real/appData/..foo" },
			],
			[
				"the real appData with a trailing slash",
				{ AI14ALL_E2E_APPDATA_PATH: "/real/appData/" },
			],
			["the real home", { ...SEAM, AI14ALL_E2E_HOME_PATH: "/real/home" }],
		])("%s", (_label, extra) => {
			const { app, setPath, setAppLogsPath } = fakeApp(false);
			expect(() =>
				migrateLegacyDataAtStartup({
					app,
					env: { ...SEAM, ...extra },
					platform: "darwin",
					homedir: "/real/home",
					log: () => {},
				}),
			).toThrow(/e2e launch refused/);
			expect(setPath).not.toHaveBeenCalled();
			expect(setAppLogsPath).not.toHaveBeenCalled();
			expect(mockRun).not.toHaveBeenCalled();
			expect(moveLegacyLogs).not.toHaveBeenCalled();
			expect(removeLegacyCodeNavCache).not.toHaveBeenCalled();
		});

		it("accepts a seam home inside the real home (it is not the home)", () => {
			start({ ...SEAM, AI14ALL_E2E_HOME_PATH: "/real/home/tmp/h" }, false);
			expect(mockRun).toHaveBeenCalledTimes(1);
		});
	});

	it("under the seam redirects appData and userData before migrating", () => {
		const { outcome, setPath } = start(SEAM, false);
		expect(setPath.mock.calls).toEqual([
			["appData", "/tmp/appdata"],
			["userData", "/tmp/appdata/Phingoo"],
		]);
		expect(mockRun).toHaveBeenCalledTimes(1);
		expect(mockRun.mock.calls[0][0]).toBe("/tmp/appdata");
		expect(outcome).toEqual({
			kind: "proceed",
			notices: [],
			appData: "/tmp/appdata",
		});
	});

	it("under the seam reports the legacy app not running without probing", () => {
		start(SEAM, false);
		expect(lastDeps().isLegacyAppRunning()).toBe(false);
		expect(isLegacyAppRunning).not.toHaveBeenCalled();
	});

	it("under the seam reports the legacy app running from env without probing", () => {
		start({ ...SEAM, AI14ALL_E2E_LEGACY_RUNNING: "1" }, false);
		expect(lastDeps().isLegacyAppRunning()).toBe(true);
		expect(isLegacyAppRunning).not.toHaveBeenCalled();
	});

	it("under the seam with a seam home redirects the logs path there", () => {
		const { setAppLogsPath } = start(
			{ ...SEAM, AI14ALL_E2E_HOME_PATH: "/tmp/h" },
			false,
		);
		expect(setAppLogsPath).toHaveBeenCalledWith("/tmp/h/Library/Logs/Phingoo");
	});

	it("under the seam without a seam home leaves the logs path alone", () => {
		expect(start(SEAM, false).setAppLogsPath).not.toHaveBeenCalled();
	});

	it("never redirects the logs path outside the seam", () => {
		expect(start({}).setAppLogsPath).not.toHaveBeenCalled();
		expect(start({}, false).setAppLogsPath).not.toHaveBeenCalled();
		expect(
			start({ AI14ALL_USER_DATA_PATH: "/ud" }).setAppLogsPath,
		).not.toHaveBeenCalled();
	});

	it("under the seam with a seam home cleans only that home", () => {
		start({ ...SEAM, AI14ALL_E2E_HOME_PATH: "/tmp/h" }, false);
		expect(moveLegacyLogs).toHaveBeenCalledWith(
			expect.objectContaining({ homedir: "/tmp/h", platform: "darwin" }),
		);
		expect(removeLegacyCodeNavCache).toHaveBeenCalledWith(
			expect.objectContaining({ homedir: "/tmp/h" }),
		);
	});

	it("under the seam without a seam home skips both cleanups", () => {
		start(SEAM, false);
		expect(mockRun).toHaveBeenCalledTimes(1);
		expect(moveLegacyLogs).not.toHaveBeenCalled();
		expect(removeLegacyCodeNavCache).not.toHaveBeenCalled();
	});

	it("with a userData override sets userData and does not migrate", () => {
		const { outcome, setPath } = start({ AI14ALL_USER_DATA_PATH: "/ud" });
		expect(setPath.mock.calls).toEqual([["userData", "/ud"]]);
		expect(mockRun).not.toHaveBeenCalled();
		expect(moveLegacyLogs).not.toHaveBeenCalled();
		expect(removeLegacyCodeNavCache).not.toHaveBeenCalled();
		expect(outcome).toEqual({
			kind: "proceed",
			notices: [],
			appData: "/real/appData",
		});
	});

	it("prefers PHINGOO_USER_DATA_PATH over the legacy override", () => {
		const { setPath } = start({
			PHINGOO_USER_DATA_PATH: "/new",
			AI14ALL_USER_DATA_PATH: "/old",
		});
		expect(setPath.mock.calls).toEqual([["userData", "/new"]]);
	});

	it("unpackaged without seam does nothing", () => {
		const { outcome, setPath } = start({}, false);
		expect(setPath).not.toHaveBeenCalled();
		expect(mockRun).not.toHaveBeenCalled();
		expect(moveLegacyLogs).not.toHaveBeenCalled();
		expect(removeLegacyCodeNavCache).not.toHaveBeenCalled();
		expect(outcome.kind).toBe("proceed");
	});

	it("packaged without seam migrates the real appData and cleans the real home", () => {
		const { outcome, setPath } = start({});
		expect(setPath).not.toHaveBeenCalled();
		expect(mockRun.mock.calls[0][0]).toBe("/real/appData");
		lastDeps().isLegacyAppRunning();
		expect(isLegacyAppRunning).toHaveBeenCalledWith(
			"darwin",
			expect.any(Function),
		);
		expect(moveLegacyLogs).toHaveBeenCalledWith(
			expect.objectContaining({ homedir: "/real/home" }),
		);
		expect(removeLegacyCodeNavCache).toHaveBeenCalledWith(
			expect.objectContaining({ homedir: "/real/home" }),
		);
		expect(outcome.appData).toBe("/real/appData");
	});

	it("passes the lock owner with this process's start time", () => {
		start({});
		expect(lastDeps().self).toEqual({
			pid: process.pid,
			startTime: "Sat Dec  6 10:00:00 2026",
		});
	});

	it("falls back to a unique owner string when the start time is unknown", () => {
		vi.mocked(processStartTime).mockReturnValueOnce("unknown");
		start({});
		expect(lastDeps().self.startTime).toMatch(/^unknown:\d+$/);
	});

	it("returns a quit outcome and skips cleanups", () => {
		mockRun.mockReturnValue({
			kind: "quit",
			reason: "legacy-app-running",
			message: "Quit ai-14all, then open Phingoo again",
		});
		const { outcome } = start({});
		expect(outcome).toEqual({
			kind: "quit",
			reason: "legacy-app-running",
			message: "Quit ai-14all, then open Phingoo again",
			appData: "/real/appData",
		});
		expect(moveLegacyLogs).not.toHaveBeenCalled();
		expect(removeLegacyCodeNavCache).not.toHaveBeenCalled();
	});
});

describe("showMigrationNotices", () => {
	const window = {} as BrowserWindow;
	const notices = [
		{ id: "a", message: "first" },
		{ id: "b", message: "second" },
	];

	function deferred() {
		let resolve!: () => void;
		const promise = new Promise<void>((r) => {
			resolve = r;
		});
		return { promise, resolve };
	}

	it("acknowledges each notice only after its dialog resolves", async () => {
		const first = deferred();
		const showMessageBox = vi
			.fn()
			.mockImplementationOnce(() => first.promise.then(() => ({ response: 0 })))
			.mockResolvedValueOnce({ response: 0 });
		const done = showMigrationNotices({
			notices,
			appData: "/ad",
			window,
			dialog: { showMessageBox },
			env: {},
			log: () => {},
		});
		await Promise.resolve();
		expect(showMessageBox).toHaveBeenCalledWith(window, {
			type: "info",
			message: "first",
		});
		expect(acknowledgeNotices).not.toHaveBeenCalled();
		first.resolve();
		await done;
		expect(vi.mocked(acknowledgeNotices).mock.calls).toEqual([
			["/ad", ["a"], expect.anything()],
			["/ad", ["b"], expect.anything()],
		]);
	});

	it("leaves a notice unacknowledged when its dialog fails and continues", async () => {
		const log = vi.fn();
		const showMessageBox = vi
			.fn()
			.mockRejectedValueOnce(new Error("window gone"))
			.mockResolvedValueOnce({ response: 0 });
		await showMigrationNotices({
			notices,
			appData: "/ad",
			window,
			dialog: { showMessageBox },
			env: {},
			log,
		});
		expect(showMessageBox).toHaveBeenCalledTimes(2);
		expect(vi.mocked(acknowledgeNotices).mock.calls).toEqual([
			["/ad", ["b"], expect.anything()],
		]);
		expect(log).toHaveBeenCalledWith(
			"migration.notice-failed",
			expect.objectContaining({ id: "a" }),
		);
	});

	it("skips the dialog under the seam with auto-ack", async () => {
		const showMessageBox = vi.fn();
		await showMigrationNotices({
			notices,
			appData: "/ad",
			window,
			dialog: { showMessageBox },
			env: { AI14ALL_E2E: "1", AI14ALL_E2E_AUTO_ACK_NOTICES: "1" },
			log: () => {},
		});
		expect(showMessageBox).not.toHaveBeenCalled();
		expect(acknowledgeNotices).toHaveBeenCalledTimes(2);
	});

	it("still shows the dialog for auto-ack without the e2e flag", async () => {
		const showMessageBox = vi.fn().mockResolvedValue({ response: 0 });
		await showMigrationNotices({
			notices,
			appData: "/ad",
			window,
			dialog: { showMessageBox },
			env: { AI14ALL_E2E_AUTO_ACK_NOTICES: "1" },
			log: () => {},
		});
		expect(showMessageBox).toHaveBeenCalledTimes(2);
		expect(acknowledgeNotices).toHaveBeenCalledTimes(2);
	});
});
