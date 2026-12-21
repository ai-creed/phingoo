import { useEffect, useRef, useState, type RefObject } from "react";

/** Content-box width of the element, or null until it has been measured. */
export function useWorkAreaWidth(
	ref: RefObject<HTMLElement | null>,
): number | null {
	const [width, setWidth] = useState<number | null>(null);
	const observerRef = useRef<ResizeObserver | null>(null);
	const observedRef = useRef<HTMLElement | null>(null);

	// The element mounts only once a repository is loaded, long after this
	// hook's first render, so every commit checks whether the node changed.
	useEffect(() => {
		const el = ref.current;
		if (el === observedRef.current) return;
		observerRef.current?.disconnect();
		observedRef.current = el;
		if (!el) {
			observerRef.current = null;
			return;
		}
		const observer = new ResizeObserver((entries) => {
			const entry = entries[entries.length - 1];
			if (!entry) return;
			const box = entry.contentBoxSize?.[0];
			setWidth(box ? box.inlineSize : entry.contentRect.width);
		});
		observer.observe(el);
		observerRef.current = observer;
	});

	useEffect(() => () => observerRef.current?.disconnect(), []);

	return width;
}
