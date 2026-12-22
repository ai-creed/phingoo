import type { editor as MonacoEditor } from "monaco-editor";

export type CommentKeyHandlers = {
	addAtCaret: () => void;
	nextThread: () => void;
	prevThread: () => void;
	editFocused: () => void;
	toggleAddressedFocused: () => void;
};

export type CommentKeyBindings = {
	add: number;
	next: number;
	prev: number;
	edit: number;
	toggleAddressed: number;
};

// Monaco KeyCode / KeyMod numeric values, matched from Monaco's ESM source.
// Using literals here avoids a runtime import of monaco-editor (which fails in
// Node / vitest because Monaco bundles browser-only APIs).
const KeyMod_CtrlCmd = 2048;
const KeyMod_Shift = 1024;
const KeyCode_KeyA = 31;
const KeyCode_KeyE = 35;
const KeyCode_KeyJ = 40;
const KeyCode_KeyK = 41;
const KeyCode_KeyX = 54;

export function installCommentKeyBindings(
	editor: MonacoEditor.IStandaloneCodeEditor,
	handlers: CommentKeyHandlers,
): CommentKeyBindings {
	const keys: CommentKeyBindings = {
		add: KeyMod_CtrlCmd | KeyMod_Shift | KeyCode_KeyA,
		next: KeyCode_KeyJ,
		prev: KeyCode_KeyK,
		edit: KeyCode_KeyE,
		toggleAddressed: KeyCode_KeyX,
	};
	// addCommand registers in a keybinding service shared by every editor, so
	// without a context the bare J/K/E/X would swallow typing in the inline
	// editor once a diff editor had mounted.
	const inDiff = "isInDiffEditor";
	editor.addCommand(keys.add, handlers.addAtCaret, inDiff);
	editor.addCommand(keys.next, handlers.nextThread, inDiff);
	editor.addCommand(keys.prev, handlers.prevThread, inDiff);
	editor.addCommand(keys.edit, handlers.editFocused, inDiff);
	editor.addCommand(
		keys.toggleAddressed,
		handlers.toggleAddressedFocused,
		inDiff,
	);
	return keys;
}
