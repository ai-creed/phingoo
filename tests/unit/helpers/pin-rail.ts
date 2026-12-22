import { vi, type Mock } from "vitest";
import { DEFAULT_PERSISTED_SETTINGS } from "../../../shared/models/persisted-settings";

/**
 * Starts the app with the file rail pinned, as a user who pressed Tree would.
 * The viewer hides the rail by default, so a flow that clicks a rail row needs
 * this. Remove with `unpinRail()` in afterEach. Pass `false` to install the
 * bridge with the rail unpinned; returns the `write` spy either way.
 */
export function pinRail(railPinned = true): Mock {
	const settings = {
		...DEFAULT_PERSISTED_SETTINGS,
		companionViewer: {
			...DEFAULT_PERSISTED_SETTINGS.companionViewer,
			railPinned,
		},
	};
	const write = vi.fn().mockResolvedValue(settings);
	(window as unknown as { phingoo?: unknown }).phingoo = {
		settings: {
			initial: settings,
			initialFirstRun: false,
			read: vi.fn().mockResolvedValue({ settings, firstRun: false }),
			write,
		},
		events: { onSettingsChanged: vi.fn().mockReturnValue(() => {}) },
	};
	return write;
}

export function unpinRail(): void {
	delete (window as unknown as { phingoo?: unknown }).phingoo;
}
