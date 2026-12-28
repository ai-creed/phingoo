export const VIEWER_RATIO_MIN = 0.3;
export const VIEWER_RATIO_MAX = 0.7;
export const VIEWER_RATIO_DEFAULT = 0.5;
export const COMPANION_MIN_SPLIT_WIDTH = 880;

export type ViewerPresentation = "closed" | "split" | "full" | "forced-full";

export function clampViewerRatio(ratio: number): number {
	if (!Number.isFinite(ratio)) {
		return VIEWER_RATIO_DEFAULT;
	}
	return Math.min(VIEWER_RATIO_MAX, Math.max(VIEWER_RATIO_MIN, ratio));
}

/** Viewer share of the work area for a divider drag. */
export function ratioFromPointer(
	workAreaLeft: number,
	workAreaWidth: number,
	pointerX: number,
): number {
	return clampViewerRatio(
		(workAreaLeft + workAreaWidth - pointerX) / workAreaWidth,
	);
}

/** Then a view covers the terminals. `null` means not measured yet. */
export const isTooNarrowToSplit = (workAreaWidth: number | null): boolean =>
	workAreaWidth !== null && workAreaWidth < COMPANION_MIN_SPLIT_WIDTH;

/** `workAreaWidth: null` means not measured yet and never forces Full. */
export function resolveViewerPresentation(input: {
	open: boolean;
	full: boolean;
	workAreaWidth: number | null;
}): ViewerPresentation {
	if (!input.open) {
		return "closed";
	}
	if (isTooNarrowToSplit(input.workAreaWidth)) {
		return "forced-full";
	}
	return input.full ? "full" : "split";
}

export function escAction(
	p: ViewerPresentation,
): "close" | "exit-full" | "none" {
	if (p === "closed") {
		return "none";
	}
	return p === "full" ? "exit-full" : "close";
}
