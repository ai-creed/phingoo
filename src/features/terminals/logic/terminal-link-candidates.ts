import type { TerminalLinkCandidate } from "../../../../shared/contracts/commands";

export type RawCandidate = {
	text: string;
	start: number;
	end: number;
	line: number | null;
	column: number | null;
	/** The full token of a `key=path` form, which may itself be a file name. */
	wholeText?: string;
};

const LEADING_WRAP = /^[()[\]{}<>"'`]+/;
const TRAILING_WRAP = /[()[\]{}<>"'`.,;:]+$/;
const POSITION_SUFFIX = /^(.+?):(\d+)(?::(\d+))?(?:-\d+)?$/;
const PAREN_POSITION = /^(.+?)\((\d+)(?:,(\d+))?\)(?=[()[\]{}<>"'`.,;:]*$)/;
const CALL_PREFIX = /^[\w.$-]+\(/;
const KEY_PREFIX = /^-{0,2}[A-Za-z_][\w.-]*=/;
const DRIVE_PREFIX = /^[A-Za-z]:/;

function toPosition(digits: string | undefined): number | null {
	if (digits === undefined) return null;
	const value = Number(digits);
	return Number.isSafeInteger(value) && value >= 1 ? value : null;
}

function closesUnopenedParen(text: string): boolean {
	let depth = 0;
	for (const char of text) {
		if (char === "(") depth++;
		else if (char === ")" && --depth < 0) return true;
	}
	return false;
}

/** Length of the `Name(` in front of a wrapped path, 0 when there is none. */
function callPrefixLength(token: string): number {
	const prefix = CALL_PREFIX.exec(token)?.[0].length ?? 0;
	if (prefix === 0) return 0;
	const inner = token.slice(prefix).replace(TRAILING_WRAP, "");
	// `copy(1).txt` closes its parenthesis inside the name: that is a file name.
	return inner === "" || closesUnopenedParen(inner) ? 0 : prefix;
}

function parsePosition(token: string): {
	text: string;
	length: number;
	line: number | null;
	column: number | null;
} {
	const body = token.replace(TRAILING_WRAP, "");
	const paren = PAREN_POSITION.exec(token);
	const match = paren ?? POSITION_SUFFIX.exec(body);
	return {
		text: match ? match[1] : body,
		length: paren ? paren[0].length : body.length,
		line: toPosition(match?.[2]),
		column: toPosition(match?.[3]),
	};
}

/** `start`/`end` are offsets into the joined line and include the position suffix. */
export function extractLinkCandidates(lineText: string): RawCandidate[] {
	const found: RawCandidate[] = [];
	for (const token of lineText.matchAll(/\S+/g)) {
		if (token[0].includes("://")) continue;
		let rest = token[0];
		const skip = (length: number) => {
			rest = rest.slice(length);
			rest = rest.slice(LEADING_WRAP.exec(rest)?.[0].length ?? 0);
		};
		skip(0);
		if (!PAREN_POSITION.test(rest)) skip(callPrefixLength(rest));

		const key = KEY_PREFIX.exec(rest)?.[0] ?? "";
		const keyed = rest;
		skip(key.length);
		const { text, length, line, column } = parsePosition(rest);
		if (text === "" || text === "." || text === "..") continue;

		const start = token.index + token[0].length - rest.length;
		const candidate: RawCandidate = {
			text,
			start,
			end: start + length,
			line,
			column,
		};
		if (key !== "" && keyed.length === key.length + rest.length) {
			candidate.wholeText = key + text;
		}
		found.push(candidate);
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
	// Removing a prefix can expose a drive letter (`./a:/app`), and main refuses
	// the whole request over one such value.
	return readingsOf(text, worktreeRoot).filter(
		(item) => !DRIVE_PREFIX.test(item.value),
	);
}

function readingsOf(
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
	if (DRIVE_PREFIX.test(written)) return [];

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
