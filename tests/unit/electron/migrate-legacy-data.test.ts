import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	cleanupHome,
	migrateLegacyDataAtStartup,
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

const mockRun = vi.mocked(runLegacyMigration);

function fakeApp(isPackaged: boolean) {
	const setPath = vi.fn();
	return {
		app: {
			isPackaged,
			setPath,
			getPath: vi.fn((name: string) =>
				name === "appData" ? "/real/appData" : `/real/${name}`,
			),
		},
		setPath,
	};
}

function start(env: NodeJS.ProcessEnv, isPackaged = true) {
	const { app, setPath } = fakeApp(isPackaged);
	const outcome = migrateLegacyDataAtStartup({
		app,
		env,
		platform: "darwin",
		homedir: "/real/home",
		log: () => {},
	});
	return { outcome, setPath };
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

	it("under the seam never invokes the real legacy probe", () => {
		start(SEAM, false);
		expect(lastDeps().isLegacyAppRunning()).toBe(false);
		vi.clearAllMocks();
		mockRun.mockReturnValue({ kind: "proceed", notices: [] });
		start({ ...SEAM, AI14ALL_E2E_LEGACY_RUNNING: "1" }, false);
		expect(lastDeps().isLegacyAppRunning()).toBe(true);
		expect(isLegacyAppRunning).not.toHaveBeenCalled();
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
