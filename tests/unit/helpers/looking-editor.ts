import { vi } from "vitest";

const cursorAt = (line: number, column: number) => ({
	selectionStartLineNumber: line,
	selectionStartColumn: column,
	positionLineNumber: line,
	positionColumn: column,
});

/**
 * What Monaco's editor does with its running lookups: all end when the cursor
 * moves, and `editor.cancelOperation` ends one.
 */
export function lookingEditor(lookups: number, column = 6) {
	const moveTo = (selections: ReturnType<typeof cursorAt>[]) => {
		const [from] = editor.selections;
		const [to] = selections;
		if (
			from.positionLineNumber !== to.positionLineNumber ||
			from.positionColumn !== to.positionColumn
		) {
			editor.lookups = 0;
		}
		editor.selections = selections;
	};
	const editor = {
		lookups,
		selections: [cursorAt(3, column), cursorAt(5, 1)],
		_contextKeyService: {
			getContextKeyValue: (key: string) =>
				key === "cancellableOperation" && editor.lookups > 0,
		},
		getSelections: () => editor.selections,
		setPosition: vi.fn((to: { lineNumber: number; column: number }) =>
			moveTo([cursorAt(to.lineNumber, to.column)]),
		),
		setSelections: vi.fn(moveTo),
		trigger: vi.fn((_source: string, id: string) => {
			if (id === "editor.cancelOperation" && editor.lookups > 0) {
				editor.lookups--;
			}
		}),
	};
	return editor;
}
