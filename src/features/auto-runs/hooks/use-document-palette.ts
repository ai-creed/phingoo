import { useSyncExternalStore } from "react";
import type { TerminalPalette } from "../../terminals/logic/terminal-themes";

function subscribe(onChange: () => void): () => void {
	const observer = new MutationObserver(onChange);
	observer.observe(document.documentElement, {
		attributes: true,
		attributeFilter: ["data-theme"],
	});
	return () => observer.disconnect();
}

const read = () =>
	(document.documentElement.getAttribute("data-theme") ??
		"dark") as TerminalPalette;

// Not useTheme: a second instance would write the menu's picks a second time.
/** The palette each window's `useTheme` has applied to its document. */
export function useDocumentPalette(): TerminalPalette {
	return useSyncExternalStore(subscribe, read);
}
