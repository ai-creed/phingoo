// The names of the files in a capture folder, for their writer and their reader.

export type CaptureName = { date: string; n: number };

const FILE_NAME = /^events-(\d{4}-\d{2}-\d{2})\.(\d+)\.jsonl$/;

/** `null` for any name the store does not give. */
export function parseCaptureName(name: string): CaptureName | null {
	const match = FILE_NAME.exec(name);
	return match && { date: match[1]!, n: Number(match[2]) };
}

/** Oldest first; `10` comes after `9`. */
export function byAge(a: CaptureName, b: CaptureName): number {
	return a.date.localeCompare(b.date) || a.n - b.n;
}
