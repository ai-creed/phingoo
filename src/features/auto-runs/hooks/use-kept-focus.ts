import { useEffect, type RefObject } from "react";
import {
	heirIn,
	heldControl,
	isUsable,
	type HeldControl,
} from "../logic/focus-heir";

/**
 * Keeps the focus in the view when the control that has it goes away or is
 * disabled, and brings it back from a dialog that closes. It would fall to the
 * body, where the overlay no longer hears Escape. A focus the operator moved
 * out of the view is left alone.
 */
export function useKeptFocus(viewRef: RefObject<HTMLElement | null>): void {
	useEffect(() => {
		const view = viewRef.current;
		if (!view) return;
		let held: HeldControl | null = null;
		// The dialogs the focus went to from the view.
		const dialogs = new Set<Element>();

		const check = () => {
			const active = document.activeElement as HTMLElement | null;
			if (active && active !== document.body && isUsable(active)) {
				const dialog = active.closest('[role="dialog"]');
				if (view.contains(active)) {
					held = heldControl(active);
					dialogs.clear();
				} else if (dialog) {
					dialogs.add(dialog);
				} else {
					held = null;
				}
				return;
			}
			if (!held || [...dialogs].some((dialog) => dialog.isConnected)) return;
			if (dialogs.size === 0 && isUsable(held.control)) {
				// The operator clicked on something that takes no focus.
				held = null;
				return;
			}
			// The reader may have scrolled away, and must stay put.
			heirIn(view, held).focus({ preventScroll: true });
		};

		// A control on its way out is still on the page while it loses the focus.
		const onFocusOut = (event: FocusEvent) => {
			if (event.relatedTarget === null) queueMicrotask(check);
		};
		const observer = new MutationObserver(check);
		observer.observe(view, {
			subtree: true,
			childList: true,
			attributeFilter: ["disabled"],
		});
		// Dialogs are drawn at the end of the body.
		observer.observe(document.body, { childList: true });
		document.addEventListener("focusin", check);
		document.addEventListener("focusout", onFocusOut);
		check();
		return () => {
			observer.disconnect();
			document.removeEventListener("focusin", check);
			document.removeEventListener("focusout", onFocusOut);
		};
	}, [viewRef]);
}
