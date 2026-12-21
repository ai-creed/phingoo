import { useEffect, useRef } from "react";
import { escAction, type ViewerPresentation } from "../logic/companion-layout";
import { ReviewBarButton } from "./ReviewBarButton";

interface CompanionViewerProps {
	presentation: Exclude<ViewerPresentation, "closed">;
	canToggleFull: boolean;
	onClose: () => void;
	onExitFull: () => void;
	onToggleFull: () => void;
	onRefresh: () => void;
	children: React.ReactNode;
}

export function CompanionViewer({
	presentation,
	canToggleFull,
	onClose,
	onExitFull,
	onToggleFull,
	onRefresh,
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

	const isFull = presentation !== "split";

	return (
		<div
			ref={rootRef}
			className="shell-companion-viewer shell-review-expanded-portal"
			data-testid="review-expanded-portal"
			data-presentation={presentation}
			tabIndex={-1}
		>
			<div className="shell-review-chipbar shell-review-expanded-portal__header">
				<span className="shell-review-chipbar__label">REVIEW</span>
				<span className="shell-review-chipbar__spacer" />
				<ReviewBarButton
					icon="refresh"
					label="Refresh"
					ariaLabel="Refresh review"
					title="Refresh review"
					onClick={onRefresh}
				/>
				<button
					type="button"
					className="shell-review-chipbar__open-btn"
					aria-label={isFull ? "Exit full view" : "Full view"}
					title={
						canToggleFull
							? isFull
								? "Exit full view"
								: "Full view"
							: "Too narrow for a split"
					}
					aria-pressed={isFull}
					disabled={!canToggleFull}
					onClick={onToggleFull}
				>
					<span>{isFull ? "Split" : "Full"}</span>
				</button>
				<ReviewBarButton
					icon="close"
					label="Close"
					ariaLabel="Close viewer"
					title="Close viewer"
					onClick={onClose}
				/>
			</div>
			<div className="shell-review-expanded-portal__body">{children}</div>
		</div>
	);
}
