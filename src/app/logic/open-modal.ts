/**
 * Whether a dialog or a menu keeps the focus and the pointer. Radix names the
 * state of both, "closed" while one is on its way out; what is written by hand
 * says that it is modal. A popover, such as a floating shell, has the role of a
 * dialog and neither of them.
 */
export const isModalOpen = (): boolean =>
	document.querySelector(
		// A jump closes the session note, whose text is saved.
		':is([role$="dialog"], [role="menu"])[data-state="open"]:not(.shell-note-sheet), [aria-modal="true"]',
	) !== null;
