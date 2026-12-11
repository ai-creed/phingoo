// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { broadcastSavedSettings } from "../../../electron/main/settings-broadcast.js";
import { DEFAULT_PERSISTED_SETTINGS } from "../../../shared/models/persisted-settings.js";

const makeTarget = (
	opts: { destroyed?: boolean; contentsDestroyed?: boolean } = {},
) => {
	const send = vi.fn();
	return {
		send,
		target: {
			isDestroyed: () => opts.destroyed ?? false,
			webContents: {
				isDestroyed: () => opts.contentsDestroyed ?? false,
				send,
			},
		},
	};
};

describe("broadcastSavedSettings", () => {
	it("sends lastSaved() to each target on settings:changed", () => {
		const snapshot = { ...DEFAULT_PERSISTED_SETTINGS, theme: "dark" as const };
		const lastSaved = vi.fn(() => snapshot);
		const a = makeTarget();
		const b = makeTarget();

		broadcastSavedSettings({ lastSaved }, [a.target, b.target]);

		expect(a.send).toHaveBeenCalledWith("settings:changed", snapshot);
		expect(b.send).toHaveBeenCalledWith("settings:changed", snapshot);
		expect(lastSaved).toHaveBeenCalledTimes(1);
	});

	it("skips a destroyed window and a destroyed webContents", () => {
		const live = makeTarget();
		const destroyedWindow = makeTarget({ destroyed: true });
		const destroyedContents = makeTarget({ contentsDestroyed: true });

		broadcastSavedSettings({ lastSaved: () => DEFAULT_PERSISTED_SETTINGS }, [
			destroyedWindow.target,
			live.target,
			destroyedContents.target,
		]);

		expect(live.send).toHaveBeenCalledTimes(1);
		expect(destroyedWindow.send).not.toHaveBeenCalled();
		expect(destroyedContents.send).not.toHaveBeenCalled();
	});

	it("returns the snapshot it sent", () => {
		const snapshot = { ...DEFAULT_PERSISTED_SETTINGS, theme: "dark" as const };
		const t = makeTarget();

		const returned = broadcastSavedSettings({ lastSaved: () => snapshot }, [
			t.target,
		]);

		expect(returned).toBe(snapshot);
	});
});
