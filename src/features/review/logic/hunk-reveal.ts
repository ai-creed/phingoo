import { anchorLineFor, type ModifiedLineRange } from "./diff-navigation";

export type Hunk = ModifiedLineRange;

function distanceTo(hunk: Hunk, line: number): number {
	const start = Math.max(1, hunk.modifiedStartLineNumber);
	// A pure deletion has no modified lines: it sits at its anchor.
	const end =
		hunk.modifiedEndLineNumber > 0 ? hunk.modifiedEndLineNumber : start;
	if (line < start) return start - line;
	if (line > end) return line - end;
	return 0;
}

/**
 * Line to reveal, always >= 1: the anchor of the hunk holding `line`, else of
 * the nearest hunk, else of the first; null with no hunks.
 */
export function pickHunkLine(
	hunks: Hunk[],
	line: number | null,
): number | null {
	if (hunks.length === 0) return null;
	if (line === null) return anchorLineFor(hunks[0]);
	let best = hunks[0];
	let bestDistance = distanceTo(best, line);
	for (const hunk of hunks.slice(1)) {
		const distance = distanceTo(hunk, line);
		if (distance < bestDistance) {
			best = hunk;
			bestDistance = distance;
		}
	}
	return anchorLineFor(best);
}
