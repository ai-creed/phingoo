import type * as Monaco from "monaco-editor";

/** Monaco tells this only to its own key bindings. */
type WithKeys = {
	_contextKeyService?: { getContextKeyValue: (key: string) => unknown };
};

function mayBeLooking(editor: Monaco.editor.ICodeEditor): boolean {
	const keys = (editor as WithKeys)._contextKeyService;
	return !keys || !!keys.getContextKeyValue("cancellableOperation");
}

const START = { lineNumber: 1, column: 1 };
/** Monaco takes the nearest place that exists. */
const END = { lineNumber: Number.MAX_SAFE_INTEGER, column: 1 };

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
		const { positionLineNumber, positionColumn } = selections[0];
		const isAtStart = positionLineNumber === 1 && positionColumn === 1;
		editor.setPosition(isAtStart ? END : START);
		editor.setSelections(selections);
	}
}
