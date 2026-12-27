import type * as Monaco from "monaco-editor";

/**
 * As Escape does while "Go to Definition" or "Go to References" is looking:
 * Monaco takes the focus to the result whenever it comes.
 */
export function cancelLookups(): void {
	// Set by register.ts, which is loaded late.
	const { monaco } = window as unknown as { monaco?: typeof Monaco };
	for (const editor of monaco?.editor.getEditors() ?? []) {
		editor.trigger("jump", "editor.cancelOperation", null);
	}
}
