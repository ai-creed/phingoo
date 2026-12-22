export type DiffLayout = "unified" | "side-by-side";
type Presentation = "split" | "full" | "forced-full";

/** `setFull: null` leaves the session's `viewerFull` field alone. */
export function chooseDiffLayout(
	next: DiffLayout,
	presentation: Presentation,
): { layout: DiffLayout; setFull: boolean | null } {
	return {
		layout: next,
		setFull: next === "side-by-side" && presentation === "split" ? true : null,
	};
}

/** Split only ever shows Unified, so leaving Full for split drops Side by side. */
export function layoutAfterPresentation(
	layout: DiffLayout,
	presentation: Presentation,
): DiffLayout {
	return presentation === "split" ? "unified" : layout;
}
