import { useCallback, useEffect, useRef, type RefObject } from "react";
import { ratioFromPointer } from "../logic/companion-layout";

interface CompanionDividerProps {
	workAreaRef: RefObject<HTMLElement | null>;
	onRatio: (ratio: number) => void;
	onCommit: (ratio: number) => void;
	onReset: () => void;
}

export function CompanionDivider({
	workAreaRef,
	onRatio,
	onCommit,
	onReset,
}: CompanionDividerProps) {
	const cleanupRef = useRef<(() => void) | null>(null);

	useEffect(() => () => cleanupRef.current?.(), []);

	const handleMouseDown = useCallback(
		(event: React.MouseEvent) => {
			if (event.button !== 0) return;
			event.preventDefault();
			cleanupRef.current?.();
			let lastRatio: number | null = null;

			const onMove = (e: MouseEvent) => {
				const rect = workAreaRef.current?.getBoundingClientRect();
				// A zero width makes ratioFromPointer divide by zero.
				if (!rect || rect.width <= 0) return;
				lastRatio = ratioFromPointer(rect.left, rect.width, e.clientX);
				onRatio(lastRatio);
			};
			const stop = () => {
				document.removeEventListener("mousemove", onMove, true);
				document.removeEventListener("mouseup", onUp, true);
				cleanupRef.current = null;
			};
			const onUp = () => {
				stop();
				if (lastRatio !== null) onCommit(lastRatio);
			};

			// Capture phase: xterm and Monaco stop mouse events from bubbling.
			document.addEventListener("mousemove", onMove, true);
			document.addEventListener("mouseup", onUp, true);
			cleanupRef.current = stop;
		},
		[workAreaRef, onRatio, onCommit],
	);

	return (
		<div
			className="shell-companion-divider"
			data-testid="companion-divider"
			role="separator"
			aria-orientation="vertical"
			aria-label="Resize viewer"
			onMouseDown={handleMouseDown}
			onDoubleClick={onReset}
		/>
	);
}
