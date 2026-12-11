import type { PersistedSettingsV1 } from "../../shared/models/persisted-settings.js";
import type { SettingsService } from "../../services/settings/settings-service.js";

type BroadcastTarget = {
	isDestroyed(): boolean;
	webContents: {
		isDestroyed(): boolean;
		send(channel: string, payload: unknown): void;
	};
};

/**
 * Sends the service's last durably saved settings to every live window. The
 * snapshot is read from the service rather than taken from the caller so a
 * broadcast can never carry a merge that was not (or not yet) persisted.
 */
export function broadcastSavedSettings(
	settingsService: Pick<SettingsService, "lastSaved">,
	targets: Iterable<BroadcastTarget>,
): PersistedSettingsV1 {
	const snapshot = settingsService.lastSaved();
	for (const target of targets) {
		if (target.isDestroyed() || target.webContents.isDestroyed()) continue;
		target.webContents.send("settings:changed", snapshot);
	}
	return snapshot;
}
