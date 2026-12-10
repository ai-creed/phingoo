/// <reference types="vite/client" />

import type { PhingooDesktopApi } from "../../shared/contracts/commands";

declare global {
	interface Window {
		phingoo: PhingooDesktopApi;
	}
}

export {};
