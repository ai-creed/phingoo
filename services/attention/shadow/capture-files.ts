// How the files in a capture folder are named and begin, for their writer and
// their reader.
import { captureRecordOf } from "./capture-schema.js";

export type CaptureName = { date: string; n: number };

const FILE_NAME = /^events-(\d{4}-\d{2}-\d{2})\.(\d+)\.jsonl$/;

/** `null` for any name the store does not give. */
export function parseCaptureName(name: string): CaptureName | null {
	const match = FILE_NAME.exec(name);
	return match && { date: match[1]!, n: Number(match[2]) };
}

/** Where the store goes on in a new file. */
export const FILE_LIMIT = 5 * 1024 * 1024;

/** A record's first fields as they are written, up to one no other has. */
const CUT_OFF = [
	/^\{"type":"(?:candidate|snapshot|gap)","ts":\d+,"terminalSessionId":"[\w.:-]{1,64}"(?:,|$)/,
	/^\{"type":"(?:report|shown)","ts":\d+,"worktreeId":"(?:[^"\\]|\\.){0,9999}"(?:,|$)/,
	/^\{"type":"dropped","ts":\d+,"count":\d+$/,
];

/**
 * Whether a file that begins with `start`, its first line with the line break
 * or all of a file without one, is the store's. Another program may give a file
 * the same name, so that line has to be a whole record. Only the one write into
 * a file without a line break can have been cut off.
 */
export function isCaptureStart(start: string): boolean {
	let first: unknown;
	try {
		first = JSON.parse(start);
	} catch {
		return !start.includes("\n") && CUT_OFF.some((from) => from.test(start));
	}
	return captureRecordOf(first) !== null;
}

/** Oldest first; `10` comes after `9`. */
export function byAge(a: CaptureName, b: CaptureName): number {
	return a.date.localeCompare(b.date) || a.n - b.n;
}
