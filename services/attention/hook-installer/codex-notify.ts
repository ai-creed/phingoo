import { parse as parseToml } from "smol-toml";
import { buildArgvHookCommand, HOOK_TAG } from "../hook-command.js";
import { deepEqual } from "./json-hooks.js";
import type { EditPlan, HookInstallAction } from "./types.js";

// Codex `notify` in ~/.codex/config.toml: an argv array Codex runs with a
// JSON payload appended as the last argument (today only on
// "agent-turn-complete").
//
// There is exactly one `notify` slot, so a notifier the user already has is
// CHAINED, never replaced: ours becomes `["sh", "-c", <script>, <tag>,
// ...theirs]` and the script ends by exec-ing "theirs" with the same payload.
// Their argv is therefore stored inside ours, which is all uninstall needs to
// put it back.
//
// The file is edited as text — only the `notify` statement is touched, every
// other byte (comments, ordering, formatting) stays — and the result is
// re-parsed and compared before it is accepted.

export const NOTIFY_COMMENT =
	"# Phingoo attention hook (zero-token agent state). Remove with: phingoo-notify uninstall-hooks";

type Span = { start: number; end: number };

/**
 * Locate the top-level `notify = [...]` statement. `start` is the first
 * character of the key, `end` is just past the closing bracket. Returns null
 * when there is none before the first table header; "unsupported" when the
 * statement exists in a form this scanner will not edit.
 */
export function findTopLevelNotify(text: string): Span | "unsupported" | null {
	let i = 0;
	const n = text.length;
	const skipString = (): boolean => {
		const q = text[i];
		const triple = text.startsWith(q.repeat(3), i);
		const close = triple ? q.repeat(3) : q;
		i += close.length;
		while (i < n) {
			if (q === '"' && text[i] === "\\") {
				i += 2;
				continue;
			}
			if (text.startsWith(close, i)) {
				i += close.length;
				return true;
			}
			if (!triple && text[i] === "\n") return false;
			i++;
		}
		return false;
	};
	const skipComment = (): void => {
		while (i < n && text[i] !== "\n") i++;
	};
	/** Consume a value starting at i; stops at end of the value's last line. */
	const skipValue = (): number | null => {
		let depth = 0;
		let end: number | null = null;
		while (i < n) {
			const c = text[i];
			if (c === '"' || c === "'") {
				if (!skipString()) return null;
				if (depth === 0) end = i;
				continue;
			}
			if (c === "#") {
				skipComment();
				continue;
			}
			if (c === "[" || c === "{") depth++;
			else if (c === "]" || c === "}") {
				depth--;
				if (depth < 0) return null;
				if (depth === 0) end = i + 1;
			} else if (c === "\n" && depth === 0) {
				return end ?? i;
			} else if (depth === 0 && !/\s/.test(c)) {
				end = i + 1;
			}
			i++;
		}
		return depth === 0 ? (end ?? i) : null;
	};

	while (i < n) {
		// Start of a statement: skip blank space and comments.
		while (i < n && /\s/.test(text[i])) i++;
		if (i >= n) return null;
		if (text[i] === "#") {
			skipComment();
			continue;
		}
		if (text[i] === "[") return null; // first table: top level is over
		const keyStart = i;
		const key = /^(?:notify|"notify"|'notify')(?=[ \t]*=)/.exec(
			text.slice(i, i + 16),
		);
		// Any key: advance to "=".
		while (i < n && text[i] !== "=" && text[i] !== "\n") {
			if (text[i] === '"' || text[i] === "'") {
				if (!skipString()) return "unsupported";
			} else i++;
		}
		if (text[i] !== "=") return "unsupported";
		i++;
		while (i < n && (text[i] === " " || text[i] === "\t")) i++;
		const isArray = text[i] === "[";
		const end = skipValue();
		if (end === null) return "unsupported";
		if (key) return isArray ? { start: keyStart, end } : "unsupported";
	}
	return null;
}

function tomlArray(items: readonly string[]): string {
	// JSON string escapes are a subset of TOML basic-string escapes for the
	// characters JSON.stringify emits (\" \\ \n \t \uXXXX).
	return `[${items.map((s) => JSON.stringify(s)).join(", ")}]`;
}

/** Split a notify argv into ours + the user's notifier chained behind it. */
export function splitNotify(value: readonly string[]): {
	ours: boolean;
	theirs: string[];
} {
	const tag = value.findIndex((s) => s.startsWith(HOOK_TAG));
	if (value[0] === "sh" && value[1] === "-c" && tag === 3) {
		return { ours: true, theirs: value.slice(4) };
	}
	return { ours: false, theirs: [...value] };
}

export function hasPhingooNotify(text: string | null): boolean {
	if (!text) return false;
	try {
		const notify = (parseToml(text) as Record<string, unknown>).notify;
		return (
			Array.isArray(notify) &&
			notify.every((s) => typeof s === "string") &&
			splitNotify(notify as string[]).ours
		);
	} catch {
		return false;
	}
}

function removeLine(text: string, line: string): string {
	const withNl = `${line}\n`;
	const at = text.indexOf(withNl);
	return at === -1 ? text : text.slice(0, at) + text.slice(at + withNl.length);
}

export function planCodexNotify(
	text: string | null,
	action: HookInstallAction,
): EditPlan {
	const src = text ?? "";
	let parsed: Record<string, unknown>;
	try {
		parsed = parseToml(src) as Record<string, unknown>;
	} catch (err) {
		return {
			ok: false,
			error: `not valid TOML (${err instanceof Error ? err.message.split("\n")[0] : String(err)})`,
		};
	}
	const current = parsed.notify;
	if (
		current !== undefined &&
		!(Array.isArray(current) && current.every((s) => typeof s === "string"))
	) {
		return { ok: false, error: "`notify` is not an array of strings" };
	}
	const { ours, theirs } = splitNotify((current as string[] | undefined) ?? []);
	if (action === "uninstall" && !ours) return { ok: true, after: text };
	const desired =
		action === "install"
			? [...buildArgvHookCommand("codex", "notify"), ...theirs]
			: theirs;
	if (current !== undefined && deepEqual(current, desired)) {
		return { ok: true, after: text };
	}

	const eol = src.includes("\r\n") ? "\r\n" : "\n";
	const statement = `notify = ${tomlArray(desired)}`;
	let after: string;
	if (current === undefined) {
		// Top-level keys must come before the first table: the very start of
		// the file is always top level.
		after = `${NOTIFY_COMMENT}${eol}${statement}${eol}${src}`;
	} else {
		const span = findTopLevelNotify(src);
		if (span === null || span === "unsupported") {
			return {
				ok: false,
				error: "`notify` is set in a form this installer does not edit",
			};
		}
		if (desired.length === 0) {
			// Remove our whole line (and its comment); we put both there.
			let lineEnd = src.indexOf("\n", span.end);
			lineEnd = lineEnd === -1 ? src.length : lineEnd + 1;
			if (src.slice(span.end, lineEnd).trim() !== "") lineEnd = span.end;
			after = src.slice(0, span.start) + src.slice(lineEnd);
		} else {
			after = src.slice(0, span.start) + statement + src.slice(span.end);
		}
		const comment = NOTIFY_COMMENT;
		if (action === "install" && !ours) {
			after =
				after.slice(0, span.start) + comment + eol + after.slice(span.start);
		} else if (action === "uninstall") {
			after = removeLine(after.replace(/\r\n/g, "\n"), comment);
			if (eol === "\r\n") after = after.replace(/\n/g, "\r\n");
		}
	}

	// Prove the text edit did exactly what was intended and nothing else.
	let reparsed: Record<string, unknown>;
	try {
		reparsed = parseToml(after) as Record<string, unknown>;
	} catch {
		return { ok: false, error: "edit would produce invalid TOML; aborted" };
	}
	const expected: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(parsed)) {
		if (k !== "notify") expected[k] = v;
	}
	const got: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(reparsed)) {
		if (k !== "notify") got[k] = v;
	}
	const notifyOk =
		desired.length === 0
			? reparsed.notify === undefined
			: deepEqual(reparsed.notify, desired);
	if (
		!notifyOk ||
		JSON.stringify(sortKeys(expected)) !== JSON.stringify(sortKeys(got))
	) {
		return { ok: false, error: "edit would change other settings; aborted" };
	}
	return { ok: true, after };
}

function sortKeys(v: unknown): unknown {
	if (Array.isArray(v)) return v.map(sortKeys);
	if (v && typeof v === "object" && !(v instanceof Date)) {
		const o = v as Record<string, unknown>;
		return Object.fromEntries(
			Object.keys(o)
				.sort()
				.map((k) => [k, sortKeys(o[k])]),
		);
	}
	return v;
}
