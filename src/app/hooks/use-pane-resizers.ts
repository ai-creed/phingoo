import { useCallback, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";

const REVIEW_RAIL_MIN = 240;
const REVIEW_RAIL_MAX = 520;
// Below ~200px the worktree list overhangs and footer icons (palette/close/
// collapse) clip — QA-measured clean floor (docs/design-specs workspace rework).
const SIDEBAR_MIN = 200;
const SIDEBAR_MAX = 480;

type Dimensions = {
	reviewRailWidth: number;
	sidebarWidth: number;
};

type Setters = {
	setReviewRailWidth: (n: number) => void;
	setSidebarWidth: (n: number) => void;
};

type ResizeHandlers = {
	handleReviewRailResizeStart: (event: ReactMouseEvent<HTMLDivElement>) => void;
	handleSidebarResizeStart: (event: ReactMouseEvent<HTMLDivElement>) => void;
};

export type UsePaneResizers = Dimensions & Setters & ResizeHandlers;

export function usePaneResizers(initial: {
	reviewRailWidth?: number;
	sidebarWidth?: number;
	/** Called once per drag, on mouseup, with the final whole-pixel width. */
	onReviewRailWidthCommit?: (width: number) => void;
}): UsePaneResizers {
	const [reviewRailWidth, setReviewRailWidth] = useState(
		initial.reviewRailWidth ?? 320,
	);
	const [sidebarWidth, setSidebarWidth] = useState(initial.sidebarWidth ?? 240);
	// A drag outlives the render that started it, so it must read the latest callback.
	const onReviewRailWidthCommitRef = useRef(initial.onReviewRailWidthCommit);
	onReviewRailWidthCommitRef.current = initial.onReviewRailWidthCommit;

	const handleReviewRailResizeStart = useCallback(
		(event: ReactMouseEvent<HTMLDivElement>) => {
			event.preventDefault();
			const startX = event.clientX;
			const startWidth = reviewRailWidth;
			let moved = false;
			let latestWidth = startWidth;

			const handleMouseMove = (moveEvent: MouseEvent) => {
				moved = true;
				latestWidth = Math.round(
					Math.min(
						REVIEW_RAIL_MAX,
						Math.max(
							REVIEW_RAIL_MIN,
							startWidth + (moveEvent.clientX - startX),
						),
					),
				);
				setReviewRailWidth(latestWidth);
			};
			const handleMouseUp = () => {
				window.removeEventListener("mousemove", handleMouseMove);
				window.removeEventListener("mouseup", handleMouseUp);
				if (moved) onReviewRailWidthCommitRef.current?.(latestWidth);
			};
			window.addEventListener("mousemove", handleMouseMove);
			window.addEventListener("mouseup", handleMouseUp);
		},
		[reviewRailWidth],
	);

	const handleSidebarResizeStart = useCallback(
		(event: ReactMouseEvent<HTMLDivElement>) => {
			event.preventDefault();
			const startX = event.clientX;
			const startWidth = sidebarWidth;

			const handleMouseMove = (moveEvent: MouseEvent) => {
				const nextWidth = Math.min(
					SIDEBAR_MAX,
					Math.max(SIDEBAR_MIN, startWidth + (moveEvent.clientX - startX)),
				);
				setSidebarWidth(nextWidth);
			};
			const handleMouseUp = () => {
				window.removeEventListener("mousemove", handleMouseMove);
				window.removeEventListener("mouseup", handleMouseUp);
			};
			window.addEventListener("mousemove", handleMouseMove);
			window.addEventListener("mouseup", handleMouseUp);
		},
		[sidebarWidth],
	);

	return {
		reviewRailWidth,
		sidebarWidth,
		setReviewRailWidth,
		setSidebarWidth,
		handleReviewRailResizeStart,
		handleSidebarResizeStart,
	};
}
