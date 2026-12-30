// @vitest-environment node
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	SettingsService,
	type PersistenceFsAdapter,
} from "../../../../services/settings/settings-service.js";
import { DEFAULT_PERSISTED_SETTINGS } from "../../../../shared/models/persisted-settings.js";

let dir: string;
let settingsPath: string;
let legacyPath: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "ofa-settings-"));
	settingsPath = join(dir, "settings.json");
	legacyPath = join(dir, "workspace-state.json");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("SettingsService.readState", () => {
	it("preserves explicit evaluation consent across restarts and unrelated writes", async () => {
		writeFileSync(settingsPath, JSON.stringify({ version: 1, theme: "dark" }));
		const service = new SettingsService(settingsPath, legacyPath);
		expect(service.readStateSync().settings.attentionEvaluation).toBeFalsy();
		await service.writeState({ attentionEvaluation: true });
		await service.writeState({ terminalFontSize: 14 });
		const reopened = new SettingsService(settingsPath, legacyPath);
		expect(reopened.readStateSync().settings).toMatchObject({
			attentionEvaluation: true,
			theme: "dark",
		});
		await reopened.writeState({ attentionEvaluation: false });
		expect(
			new SettingsService(settingsPath, legacyPath).readStateSync().settings
				.attentionEvaluation,
		).toBe(false);
	});
	it("missing file → defaults, firstRun: true, file created", async () => {
		const svc = new SettingsService(settingsPath, legacyPath);
		const { settings, firstRun } = await svc.readState();
		expect(firstRun).toBe(true);
		expect(settings).toEqual(DEFAULT_PERSISTED_SETTINGS);
		expect(JSON.parse(readFileSync(settingsPath, "utf8")).version).toBe(1);
	});

	it("missing file + legacy workspace-state → seeds restorePreference and usageTelemetry", async () => {
		writeFileSync(
			legacyPath,
			JSON.stringify({
				version: 2,
				restorePreference: "alwaysRestore",
				activeWorkspaceId: null,
				workspaceOrder: [],
				workspaces: [],
				usageTelemetry: {
					enabled: false,
					includeUntracked: true,
					chipRange: "month",
				},
			}),
		);
		const svc = new SettingsService(settingsPath, legacyPath);
		const { settings, firstRun } = await svc.readState();
		expect(firstRun).toBe(true);
		expect(settings.restorePreference).toBe("alwaysRestore");
		expect(settings.usageTelemetry).toEqual({
			enabled: false,
			includeUntracked: true,
			chipRange: "month",
			codexLimitAlerts: true,
			insights: { enabled: true, noticeShown: false },
		});
	});

	it("missing file + legacy v1 workspace-state (no usageTelemetry) → seeds restorePreference", async () => {
		writeFileSync(
			legacyPath,
			JSON.stringify({
				version: 1,
				restorePreference: "alwaysRestore",
				snapshot: null,
			}),
		);
		const svc = new SettingsService(settingsPath, legacyPath);
		const { settings, firstRun } = await svc.readState();
		expect(firstRun).toBe(true);
		expect(settings.restorePreference).toBe("alwaysRestore");
	});

	it("corrupt JSON → overwritten with defaults, firstRun: false", async () => {
		writeFileSync(settingsPath, "{not json");
		const svc = new SettingsService(settingsPath, legacyPath);
		const { settings, firstRun } = await svc.readState();
		expect(firstRun).toBe(false);
		expect(settings).toEqual(DEFAULT_PERSISTED_SETTINGS);
		expect(JSON.parse(readFileSync(settingsPath, "utf8"))).toEqual(
			DEFAULT_PERSISTED_SETTINGS,
		);
	});

	it("newer schema → defaults served, file NOT overwritten", async () => {
		const future = JSON.stringify({ version: 99, mystery: true });
		writeFileSync(settingsPath, future);
		const svc = new SettingsService(settingsPath, legacyPath);
		const { settings, firstRun } = await svc.readState();
		expect(firstRun).toBe(false);
		expect(settings).toEqual(DEFAULT_PERSISTED_SETTINGS);
		expect(readFileSync(settingsPath, "utf8")).toBe(future);
	});
});

describe("SettingsService.writeState", () => {
	it("merges a patch over current state and persists", async () => {
		const svc = new SettingsService(settingsPath, legacyPath);
		await svc.readState();
		const merged = await svc.writeState({
			theme: "warm",
			terminalFontSize: 15,
		});
		expect(merged.theme).toBe("warm");
		expect(merged.terminalFontSize).toBe(15);
		expect(merged.agentResume).toBe("auto");
		expect(JSON.parse(readFileSync(settingsPath, "utf8")).theme).toBe("warm");
	});

	it("serializes overlapping writes (last submitted wins)", async () => {
		const svc = new SettingsService(settingsPath, legacyPath);
		await svc.readState();
		await Promise.all([
			svc.writeState({ theme: "dark" }),
			svc.writeState({ theme: "tui" }),
		]);
		expect(JSON.parse(readFileSync(settingsPath, "utf8")).theme).toBe("tui");
	});

	it("a partial usageTelemetry patch deep-merges instead of resetting the other fields to defaults", async () => {
		const svc = new SettingsService(settingsPath, legacyPath);
		await svc.readState();
		await svc.writeState({
			usageTelemetry: {
				enabled: true,
				includeUntracked: true,
				chipRange: "month",
			},
		});
		const merged = await svc.writeState({ usageTelemetry: { enabled: false } });
		expect(merged.usageTelemetry).toEqual({
			enabled: false,
			includeUntracked: true,
			chipRange: "month",
			codexLimitAlerts: true,
			insights: { enabled: true, noticeShown: false },
		});
	});

	// This is the regression a shallow `{ ...current, ...patch }` merge fails: an
	// empty sub-patch would replace phoneBridge with `{}`, and the final
	// PersistedSettingsV1Schema.parse would throw on the required `enabled`.
	it("deep-merges a partial phoneBridge sub-patch (empty sub-patch preserves the nested value)", async () => {
		const svc = new SettingsService(settingsPath, legacyPath);
		await svc.readState();
		await svc.writeState({ phoneBridge: { enabled: true } });
		const merged = await svc.writeState({ phoneBridge: {} });
		expect(merged.phoneBridge.enabled).toBe(true);
		const reread = (await svc.readState()).settings;
		expect(reread.phoneBridge.enabled).toBe(true);
	});

	it("writeState persists a phoneBridge patch and preserves sibling settings", async () => {
		const svc = new SettingsService(settingsPath, legacyPath);
		await svc.readState();
		await svc.writeState({ theme: "dark" });
		const merged = await svc.writeState({ phoneBridge: { enabled: true } });
		expect(merged.phoneBridge.enabled).toBe(true);
		expect(merged.theme).toBe("dark"); // sibling not clobbered by the phoneBridge patch
	});
});

describe("SettingsService.writeState terminalConfirm", () => {
	it("sequential partial writes preserve siblings: close=false then restart=false → both false", async () => {
		const svc = new SettingsService(settingsPath, legacyPath);
		await svc.readState();
		await svc.writeState({ terminalConfirm: { close: false } });
		const after = await svc.writeState({ terminalConfirm: { restart: false } });
		expect(after.terminalConfirm).toEqual({ restart: false, close: false });
	});
});

describe("SettingsService.writeState companionViewer", () => {
	it("a partial companionViewer patch keeps the other keys", async () => {
		const svc = new SettingsService(settingsPath, legacyPath);
		await svc.readState();
		await svc.writeState({ companionViewer: { splitRatio: 0.4 } });
		const after = await svc.writeState({
			companionViewer: { railPinned: true },
		});
		expect(after.companionViewer).toEqual({
			splitRatio: 0.4,
			railPinned: true,
			railWidth: 320,
		});
	});
});

// Mirrors the four async readState() cases above — readStateSync() backs the
// preload's synchronous settings:readSync IPC so settings.initial can be
// served before first paint, and must share identical parse/seed semantics.
describe("SettingsService.readStateSync", () => {
	it("missing file → defaults, firstRun: true, file created", () => {
		const svc = new SettingsService(settingsPath, legacyPath);
		const { settings, firstRun } = svc.readStateSync();
		expect(firstRun).toBe(true);
		expect(settings).toEqual(DEFAULT_PERSISTED_SETTINGS);
		expect(JSON.parse(readFileSync(settingsPath, "utf8")).version).toBe(1);
	});

	it("missing file + legacy workspace-state → seeds restorePreference and usageTelemetry", () => {
		writeFileSync(
			legacyPath,
			JSON.stringify({
				version: 2,
				restorePreference: "alwaysRestore",
				activeWorkspaceId: null,
				workspaceOrder: [],
				workspaces: [],
				usageTelemetry: {
					enabled: false,
					includeUntracked: true,
					chipRange: "month",
				},
			}),
		);
		const svc = new SettingsService(settingsPath, legacyPath);
		const { settings, firstRun } = svc.readStateSync();
		expect(firstRun).toBe(true);
		expect(settings.restorePreference).toBe("alwaysRestore");
		expect(settings.usageTelemetry).toEqual({
			enabled: false,
			includeUntracked: true,
			chipRange: "month",
			codexLimitAlerts: true,
			insights: { enabled: true, noticeShown: false },
		});
	});

	it("corrupt JSON → overwritten with defaults, firstRun: false", () => {
		writeFileSync(settingsPath, "{not json");
		const svc = new SettingsService(settingsPath, legacyPath);
		const { settings, firstRun } = svc.readStateSync();
		expect(firstRun).toBe(false);
		expect(settings).toEqual(DEFAULT_PERSISTED_SETTINGS);
		expect(JSON.parse(readFileSync(settingsPath, "utf8"))).toEqual(
			DEFAULT_PERSISTED_SETTINGS,
		);
	});

	it("newer schema → defaults served, file NOT overwritten", () => {
		const future = JSON.stringify({ version: 99, mystery: true });
		writeFileSync(settingsPath, future);
		const svc = new SettingsService(settingsPath, legacyPath);
		const { settings, firstRun } = svc.readStateSync();
		expect(firstRun).toBe(false);
		expect(settings).toEqual(DEFAULT_PERSISTED_SETTINGS);
		expect(readFileSync(settingsPath, "utf8")).toBe(future);
	});
});

describe("SettingsService failure-safe writes", () => {
	function failingRenameOnce(): PersistenceFsAdapter {
		let failed = false;
		return {
			mkdir,
			writeFile,
			unlink,
			rename: (async (...args: Parameters<typeof rename>) => {
				if (!failed) {
					failed = true;
					throw new Error("rename failed");
				}
				return rename(...args);
			}) as typeof rename,
		};
	}

	async function loadedService(): Promise<SettingsService> {
		const svc = new SettingsService(
			settingsPath,
			legacyPath,
			failingRenameOnce(),
		);
		// Seed the file with a plain service so the injected failure is saved
		// for the first write under test rather than the first-run seed.
		await new SettingsService(settingsPath, legacyPath).readState();
		await svc.readState();
		return svc;
	}

	it("a failed save rejects and leaves lastSaved() unchanged", async () => {
		const svc = await loadedService();
		await expect(
			svc.writeState({ phoneBridge: { enabled: true } }),
		).rejects.toThrow();
		expect(svc.lastSaved().phoneBridge.enabled).toBe(false);
	});

	it("a later write of another setting does not carry the failed change", async () => {
		const svc = await loadedService();
		await svc.writeState({ phoneBridge: { enabled: true } }).catch(() => {});
		const merged = await svc.writeState({ theme: "dark" });
		expect(merged.phoneBridge.enabled).toBe(false);
		expect(
			JSON.parse(readFileSync(settingsPath, "utf8")).phoneBridge.enabled,
		).toBe(false);
	});

	it("a write issued while the failing one is pending does not carry it either", async () => {
		const svc = await loadedService();
		const failing = svc.writeState({ phoneBridge: { enabled: true } });
		const next = svc.writeState({ theme: "dark" });
		await failing.catch(() => {});
		expect((await next).phoneBridge.enabled).toBe(false);
	});

	it("two successful writes issued together both land (merge happens in turn)", async () => {
		const svc = new SettingsService(settingsPath, legacyPath);
		await svc.readState();
		const [, b] = await Promise.all([
			svc.writeState({ theme: "dark" }),
			svc.writeState({ terminalFontSize: 15 }),
		]);
		expect(b).toMatchObject({ theme: "dark", terminalFontSize: 15 });
	});

	it("lastSaved() returns the read state after readStateSync()", () => {
		const svc = new SettingsService(settingsPath, legacyPath);
		const { settings } = svc.readStateSync();
		expect(svc.lastSaved()).toEqual(settings);
	});

	it("lastSaved() throws before anything is loaded", () => {
		const svc = new SettingsService(settingsPath, legacyPath);
		expect(() => svc.lastSaved()).toThrow("settings not loaded");
	});
});

describe("SettingsService.readState racing a save", () => {
	// Once armed, the next settings-file read completes against the disk
	// (signalling `readDone`) but is handed back to the service only after
	// `release()`, so a save can land in between.
	function holdNextRead() {
		let armed = false;
		let release!: () => void;
		let markReadDone!: () => void;
		const released = new Promise<void>((resolve) => {
			release = resolve;
		});
		const readDone = new Promise<void>((resolve) => {
			markReadDone = resolve;
		});
		const fs: PersistenceFsAdapter = {
			mkdir,
			writeFile,
			rename,
			unlink,
			readFile: (async (...args: Parameters<typeof readFile>) => {
				if (!armed) return readFile(...args);
				armed = false;
				const result = readFile(...args);
				await result.catch(() => {});
				markReadDone();
				await released;
				return result;
			}) as typeof readFile,
		};
		return { fs, arm: () => (armed = true), readDone, release };
	}

	function savedFile(): Record<string, unknown> {
		return JSON.parse(readFileSync(settingsPath, "utf8"));
	}

	it("a save that lands while a read is in flight is not undone by the read", async () => {
		const held = holdNextRead();
		const svc = new SettingsService(settingsPath, legacyPath, held.fs);
		await svc.readState();
		held.arm();
		const reading = svc.readState();
		await held.readDone;
		await svc.writeState({ theme: "dark" });
		held.release();
		const { settings } = await reading;
		expect(svc.lastSaved().theme).toBe("dark");
		expect(settings).toEqual(svc.lastSaved());
		await svc.writeState({ terminalFontSize: 15 });
		expect(savedFile()).toMatchObject({ theme: "dark", terminalFontSize: 15 });
	});

	it("a first-run read racing a save does not overwrite the saved patch with the seed", async () => {
		const held = holdNextRead();
		const svc = new SettingsService(settingsPath, legacyPath, held.fs);
		held.arm();
		const reading = svc.readState();
		await held.readDone;
		await svc.writeState({ theme: "dark" });
		held.release();
		const { settings } = await reading;
		expect(svc.lastSaved().theme).toBe("dark");
		expect(settings).toEqual(svc.lastSaved());
		expect(savedFile()).toMatchObject({ theme: "dark" });
		await svc.writeState({ terminalFontSize: 15 });
		expect(savedFile()).toMatchObject({ theme: "dark", terminalFontSize: 15 });
	});
});
