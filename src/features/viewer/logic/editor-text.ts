const BOM = "\uFEFF";

/**
 * Monaco drops a leading BOM and rewrites mixed line endings when it builds a
 * model, so its text can differ from the bytes on disk without any edit.
 */
export function sameEditorText(a: string, b: string): boolean {
	return a === b || canonical(a) === canonical(b);
}

/** Puts back the BOM the file had on disk when the editor text lost it. */
export function withOriginalBom(text: string, original: string): string {
	return original.startsWith(BOM) && !text.startsWith(BOM) ? BOM + text : text;
}

function canonical(text: string): string {
	return (text.startsWith(BOM) ? text.slice(1) : text).replace(/\r\n/g, "\n");
}
