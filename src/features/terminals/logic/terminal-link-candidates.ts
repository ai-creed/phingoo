import type { TerminalLinkCandidate } from "../../../../shared/contracts/commands";

export type RawCandidate = {
	text: string;
	start: number;
	end: number;
	line: number | null;
	column: number | null;
};

const LEADING_WRAP = /^[()[\]{}<>"'`]+/;
const TRAILING_WRAP = /[()[\]{}<>"'`.,;:]+$/;
const POSITION_SUFFIX = /^(.+?):(\d+)(?::(\d+))?$/;

function toPosition(digits: string | undefined): number | null {
	if (digits === undefined) return null;
	const value = Number(digits);
	return Number.isSafeInteger(value) && value >= 1 ? value : null;
}

/** `start`/`end` are offsets into the joined line and include the position suffix. */
export function extractLinkCandidates(lineText: string): RawCandidate[] {
	const found: RawCandidate[] = [];
	for (const token of lineText.matchAll(/\S+/g)) {
		const raw = token[0];
		const leading = LEADING_WRAP.exec(raw)?.[0].length ?? 0;
		const body = raw.slice(leading).replace(TRAILING_WRAP, "");
		if (body === "" || body === "." || body === "..") continue;
		if (body.includes("://")) continue;

		const start = token.index + leading;
		const suffix = POSITION_SUFFIX.exec(body);
		found.push({
			text: suffix ? suffix[1] : body,
			start,
			end: start + body.length,
			line: toPosition(suffix?.[2]),
			column: toPosition(suffix?.[3]),
		});
	}
	return found;
}

/** Resolves `.` and `..` segments; null when the path climbs out of its root. */
function resolveSegments(path: string): string | null {
	const stack: string[] = [];
	for (const segment of path.split("/")) {
		if (segment === "" || segment === ".") continue;
		if (segment === "..") {
			if (stack.pop() === undefined) return null;
			continue;
		}
		stack.push(segment);
	}
	return stack.length > 0 ? stack.join("/") : null;
}

/**
 * The verification items for one candidate. Pure string work: an absolute path
 * is only ever sent in its worktree-relative form, and anything that leaves the
 * worktree yields no item at all.
 */
export function classifyCandidate(
	text: string,
	worktreeRoot: string,
): TerminalLinkCandidate[] {
	if (text === "" || text.includes("\0")) return [];
	const written = text.replaceAll("\\", "/");
	const root = worktreeRoot.replaceAll("\\", "/").replace(/\/+$/, "");

	if (written.startsWith("/")) {
		// An empty root would make every absolute path "inside" it.
		if (root === "" || !written.startsWith(`${root}/`)) return [];
		const relative = resolveSegments(written.slice(root.length + 1));
		return relative === null ? [] : [{ kind: "path", value: relative }];
	}
	if (/^[A-Za-z]:/.test(written)) return [];

	const resolved = resolveSegments(written);
	if (resolved === null) return [];
	if (!written.includes("/")) return [{ kind: "name", value: resolved }];

	const items: TerminalLinkCandidate[] = [{ kind: "path", value: resolved }];
	// A git diff header writes a/ or b/ in front of the real path.
	if (/^[ab]\//.test(written)) {
		const stripped = resolveSegments(written.slice(2));
		if (stripped !== null && stripped !== resolved) {
			items.push({ kind: "path", value: stripped });
		}
	}
	return items;
}

export function joinWrappedRows(
	rows: { text: string; isWrapped: boolean }[],
	rowIndex: number,
): { text: string; firstRow: number; rowOffsets: number[] } {
	let firstRow = rowIndex;
	while (firstRow > 0 && rows[firstRow]?.isWrapped) firstRow--;
	let text = "";
	const rowOffsets: number[] = [];
	for (let row = firstRow; row < rows.length; row++) {
		if (row > firstRow && !rows[row].isWrapped) break;
		rowOffsets.push(text.length);
		text += rows[row].text;
	}
	return { text, firstRow, rowOffsets };
}
