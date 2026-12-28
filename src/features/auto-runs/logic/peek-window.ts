export const PEEK_ROWS = 10;

/** First row of the window that ends at the lowest row with text (-1: none). */
export function peekTopRow(lowestRowWithText: number, rows: number): number {
	const lowest = Math.min(lowestRowWithText, rows - 1);
	return Math.max(0, lowest - (PEEK_ROWS - 1));
}
