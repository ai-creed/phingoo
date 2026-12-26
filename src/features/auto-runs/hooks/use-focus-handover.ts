import { useCallback, type RefObject } from "react";

/**
 * A ref for a control that can go away while focused. The focus would fall to
 * the body, where the overlay no longer hears Escape, so it moves to `heir`.
 */
export function useFocusHandover(
	heir: RefObject<HTMLElement | null>,
): (node: HTMLElement | null) => (() => void) | undefined {
	return useCallback(
		(node) => {
			if (!node) return;
			return () => {
				if (document.activeElement === node) heir.current?.focus();
			};
		},
		[heir],
	);
}
