import type * as Monaco from "monaco-editor";

/** Monaco tells this only to its own key bindings. */
type WithKeys = {
	_contextKeyService?: { getContextKeyValue: (key: string) => unknown };
};

function mayBeLooking(editor: Monaco.editor.ICodeEditor): boolean {
	const keys = (editor as WithKeys)._contextKeyService;
	return !keys || !!keys.getContextKeyValue("cancellableOperation");
}

/**
 * Ends every "Go to Definition" and "Go to References" that is still looking:
 * Monaco takes the focus to a result whenever it comes.
 *
 * Moving the cursor ends them all. `editor.cancelOperation` ends only the last,
 * and Monaco then loses track of the others.
 */
export function cancelLookups(): void {
	// Set by register.ts, which is loaded late.
	const { monaco } = window as unknown as { monaco?: typeof Monaco };
	for (const editor of monaco?.editor.getEditors() ?? []) {
		const selections = mayBeLooking(editor) && editor.getSelections();
		if (!selections) continue;
		const { positionLineNumber: lineNumber, positionColumn } = selections[0];
		editor.setPosition({ lineNumber, column: positionColumn === 1 ? 2 : 1 });
		editor.setSelections(selections);
	}
}
