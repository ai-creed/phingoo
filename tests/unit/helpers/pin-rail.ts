import { vi } from "vitest";
import { DEFAULT_PERSISTED_SETTINGS } from "../../../shared/models/persisted-settings";

/**
 * Starts the app with the file rail pinned, as a user who pressed Tree would.
 * The viewer hides the rail by default, so a flow that clicks a rail row needs
 * this. Remove with `unpinRail()` in afterEach.
 */
export function pinRail(): void {
	const settings = {
		...DEFAULT_PERSISTED_SETTINGS,
		companionViewer: {
			...DEFAULT_PERSISTED_SETTINGS.companionViewer,
			railPinned: true,
		},
	};
	(window as unknown as { phingoo?: unknown }).phingoo = {
		settings: {
			initial: settings,
			initialFirstRun: false,
			read: vi.fn().mockResolvedValue({ settings, firstRun: false }),
			write: vi.fn().mockResolvedValue(settings),
		},
		events: { onSettingsChanged: vi.fn().mockReturnValue(() => {}) },
	};
}

export function unpinRail(): void {
	delete (window as unknown as { phingoo?: unknown }).phingoo;
}
