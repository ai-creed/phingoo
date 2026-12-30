/**
 * When a transcript is read for something the agent has just done, which can be
 * written after the screen shows it. All times are in ms after the first read.
 */
const RETRY_MS = 250;
/** No read starts later than this. */
const LAST_START_MS = 2_000;
/** Before the limit, as timers fire late: one due at the limit would miss it. */
const LAST_DUE_MS = 1_900;
/** How long an answer to a read that started in time still counts. */
const ANSWER_GRACE_MS = 250;

/** No answer counts from here on. */
export const READS_END_MS = LAST_START_MS + ANSWER_GRACE_MS;

export function mayStartRead(elapsed: number): boolean {
	return elapsed <= LAST_START_MS;
}

/** When the read after the one started at `lastStart` is due; null for none. */
export function nextReadDue(lastStart: number, elapsed: number): number | null {
	if (lastStart >= LAST_DUE_MS || !mayStartRead(elapsed)) return null;
	const slot = Math.max(
		Math.floor(lastStart / RETRY_MS) + 1,
		Math.ceil(elapsed / RETRY_MS),
	);
	return Math.min(slot * RETRY_MS, LAST_DUE_MS);
}
