/**
 * Whether a dialog covers the window. Radix names the state of its dialogs,
 * "closed" while one is on its way out; what is written by hand says that it is
 * modal. A popover, such as a floating shell, has the role and neither of them.
 */
export const isDialogOpen = (): boolean =>
	document.querySelector(
		// A jump closes the session note, whose text is saved.
		'[role$="dialog"][data-state="open"]:not(.shell-note-sheet), [aria-modal="true"]',
	) !== null;
