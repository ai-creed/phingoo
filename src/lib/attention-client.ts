import type { PhingooDesktopApi } from "../../shared/contracts/commands";

/**
 * Typed wrapper around the attention-detector part of the preload bridge
 * (`window.phingoo.attention`). The bridge is optional — absent in
 * non-Electron contexts (unit tests, future non-desktop shells) — so every
 * call degrades to a no-op instead of throwing. Kept out of
 * `desktop-client.ts` so suites that mock that module wholesale need no stub.
 */
function bridge(): PhingooDesktopApi["attention"] {
	return (window.phingoo as PhingooDesktopApi | undefined)?.attention;
}

export const attention: NonNullable<PhingooDesktopApi["attention"]> = {
	onVerdict: (listener) => bridge()?.onVerdict(listener) ?? (() => {}),
	onFocusSession: (listener) =>
		bridge()?.onFocusSession(listener) ?? (() => {}),
	syncContext: (context) => bridge()?.syncContext(context),
};
