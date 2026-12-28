import { afterEach, describe, expect, it, vi } from "vitest";
import { cancelLookups } from "../../../../src/features/code-nav/monaco/cancel-lookups";
import { lookingEditor } from "../../helpers/looking-editor";

const withEditors = (editors: object[]) =>
	vi.stubGlobal("monaco", { editor: { getEditors: () => editors } });

describe("cancelLookups", () => {
	afterEach(() => void vi.unstubAllGlobals());

	it("ends every lookup of every editor", () => {
		const editors = [lookingEditor(3), lookingEditor(1)];
		withEditors(editors);

		cancelLookups();

		expect(editors.map(({ lookups }) => lookups)).toEqual([0, 0]);
	});

	it.each<[string, { text?: string; at: number[] }]>([
		["in the middle", { at: [3, 2] }],
		["at the beginning", { at: [1, 1] }],
		["at the end", { at: [3, 6] }],
		["before a character of two units", { at: [2, 1] }],
		["the same at the beginning", { text: "𝒳", at: [1, 1] }],
		["on an empty line", { text: "one\n\ntwo", at: [2, 1] }],
		["on an empty first line", { text: "\none", at: [1, 1] }],
		["on an empty last line", { text: "one\n", at: [2, 1] }],
		["at the end of the only line", { text: "one", at: [1, 4] }],
	])("ends them with the cursor %s, and leaves it there", (_, where) => {
		const editor = lookingEditor(2, where);
		const { selections } = editor;
		withEditors([editor]);

		cancelLookups();

		expect(editor.lookups).toBe(0);
		expect(editor.selections).toEqual(selections);
	});

	it("does no harm in an empty file", () => {
		const editor = lookingEditor(1, { text: "", at: [1, 1] });
		const { selections } = editor;
		withEditors([editor]);

		cancelLookups();

		expect(editor.selections).toEqual(selections);
	});

	it("does not touch an editor that has none", () => {
		const editor = lookingEditor(0);
		withEditors([editor]);

		cancelLookups();

		expect(editor.trigger).not.toHaveBeenCalled();
		expect(editor.setPosition).not.toHaveBeenCalled();
		expect(editor.setSelections).not.toHaveBeenCalled();
	});

	it("ends them also if Monaco does not tell whether there are any", () => {
		const editor = lookingEditor(3);
		withEditors([Object.assign(editor, { _contextKeyService: undefined })]);

		cancelLookups();

		expect(editor.lookups).toBe(0);
	});

	it("passes over an editor that shows no file", () => {
		const shown = lookingEditor(1);
		const empty = Object.assign(lookingEditor(1), {
			getSelections: () => null,
		});
		withEditors([empty, shown]);

		cancelLookups();

		expect(shown.lookups).toBe(0);
	});

	it("does nothing while Monaco is not loaded", () => {
		expect(cancelLookups).not.toThrow();
	});
});
