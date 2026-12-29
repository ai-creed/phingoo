// How the files in a capture folder are named and begin, for their writer and
// their reader.

export type CaptureName = { date: string; n: number };

const FILE_NAME = /^events-(\d{4}-\d{2}-\d{2})\.(\d+)\.jsonl$/;

/** `null` for any name the store does not give. */
export function parseCaptureName(name: string): CaptureName | null {
	const match = FILE_NAME.exec(name);
	return match && { date: match[1]!, n: Number(match[2]) };
}

/** Enough of a file for `isCaptureHead`. */
export const HEAD_BYTES = 40;

const FIRST_RECORD =
	/^\{"type":"(?:candidate|report|shown|snapshot|gap|dropped)","ts":\d/;

/** Another program may give a file the same name, but not the same beginning. */
export function isCaptureHead(head: string): boolean {
	return FIRST_RECORD.test(head);
}

/** Oldest first; `10` comes after `9`. */
export function byAge(a: CaptureName, b: CaptureName): number {
	return a.date.localeCompare(b.date) || a.n - b.n;
}
