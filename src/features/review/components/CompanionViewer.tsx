import { useEffect, useRef } from "react";
import { escAction, type ViewerPresentation } from "../logic/companion-layout";

interface CompanionViewerProps {
	presentation: Exclude<ViewerPresentation, "closed">;
	onClose: () => void;
	onExitFull: () => void;
	children: React.ReactNode;
}

export function CompanionViewer({
	presentation,
	onClose,
	onExitFull,
	children,
}: CompanionViewerProps) {
	const rootRef = useRef<HTMLDivElement>(null);

	// Esc acts only when it comes from inside the viewer, so dismissing a
	// context menu or working in the terminal never closes it. defaultPrevented
	// is respected (Monaco swallows Esc). This is the only Esc handler: inner
	// inputs let the key bubble here, so a voluntary Full takes two presses.
	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.defaultPrevented) return;
			const root = rootRef.current;
			if (!root || !root.contains(event.target as Node)) return;
			const action = escAction(presentation);
			if (action === "none") return;
			event.preventDefault();
			if (action === "exit-full") onExitFull();
			else onClose();
		};
		document.addEventListener("keydown", onKeyDown);
		return () => document.removeEventListener("keydown", onKeyDown);
	}, [presentation, onClose, onExitFull]);

	return (
		<div
			ref={rootRef}
			className="shell-companion-viewer shell-review-expanded-portal"
			data-testid="review-expanded-portal"
			data-presentation={presentation}
			tabIndex={-1}
		>
			<div className="shell-review-expanded-portal__body">{children}</div>
		</div>
	);
}
