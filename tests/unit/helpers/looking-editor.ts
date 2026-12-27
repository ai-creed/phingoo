import { vi } from "vitest";

const cursorAt = (line: number, column: number) => ({
	selectionStartLineNumber: line,
	selectionStartColumn: column,
	positionLineNumber: line,
	positionColumn: column,
});

const between = (least: number, value: number, most: number) =>
	Math.min(Math.max(value, least), most);

/**
 * What Monaco's editor does with its running lookups: all end when the cursor
 * moves, and `editor.cancelOperation` ends one. A place that does not exist, or
 * is inside a character, becomes the nearest one before it.
 */
export function lookingEditor(
	lookups: number,
	{ text = "one\n𝒳 two\nthree", at = [3, 2] } = {},
) {
	const lines = text.split("\n");
	const valid = (line: number, column: number) => {
		const lineNumber = between(1, line, lines.length);
		const shown = lines[lineNumber - 1];
		const to = line > lines.length ? Infinity : column;
		const valid = between(1, to, shown.length + 1);
		const isInside = /[\uD800-\uDBFF]/.test(shown[valid - 2] ?? "");
		return cursorAt(lineNumber, isInside ? valid - 1 : valid);
	};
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
		selections: [cursorAt(at[0], at[1]), cursorAt(1, 1)],
		_contextKeyService: {
			getContextKeyValue: (key: string) =>
				key === "cancellableOperation" && editor.lookups > 0,
		},
		getSelections: () => editor.selections,
		setPosition: vi.fn((to: { lineNumber: number; column: number }) =>
			moveTo([valid(to.lineNumber, to.column)]),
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
