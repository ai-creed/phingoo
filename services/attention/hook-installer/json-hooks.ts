import { isPhingooHookCommand } from "../hook-command.js";
import type { EditPlan, HookInstallAction } from "./types.js";

// Editing of the `{ "hooks": { "<Event>": [ { matcher?, hooks: [ {type,
// command, …} ] } ] } }` shape that Claude Code settings.json, Gemini CLI
// settings.json, Qwen Code settings.json and Codex hooks.json all share.
//
// Rules: our entries are recognized by their command (it carries the
// `phingoo-attention-hook` tag as `$0`), never by position; every other key,
// group and hook is carried over as parsed; a file that is not strict JSON
// with the expected container types is reported and left alone.

export type JsonHookSpec = {
	/** Event name -> the hook object to register for it. */
	entries: ReadonlyArray<{
		event: string;
		hook: Record<string, unknown>;
		matcher?: string;
	}>;
};

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
type JsonObject = { [k: string]: Json };

function isObject(v: unknown): v is JsonObject {
	return !!v && typeof v === "object" && !Array.isArray(v);
}

export function deepEqual(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (Array.isArray(a) && Array.isArray(b)) {
		return a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
	}
	if (isObject(a) && isObject(b)) {
		const ka = Object.keys(a);
		const kb = Object.keys(b);
		return (
			ka.length === kb.length &&
			ka.every((k, i) => k === kb[i] && deepEqual(a[k], b[k]))
		);
	}
	return false;
}

function isOurHook(hook: unknown): boolean {
	return isObject(hook) && isPhingooHookCommand(hook.command);
}

/** Does this group consist only of hooks we installed? */
function isOurGroup(group: unknown): boolean {
	return (
		isObject(group) &&
		Array.isArray(group.hooks) &&
		group.hooks.length > 0 &&
		group.hooks.every(isOurHook)
	);
}

function stripOurs(groups: Json[]): Json[] {
	const out: Json[] = [];
	for (const group of groups) {
		if (isOurGroup(group)) continue;
		if (isObject(group) && Array.isArray(group.hooks)) {
			const kept = group.hooks.filter((h) => !isOurHook(h));
			out.push(
				kept.length === group.hooks.length ? group : { ...group, hooks: kept },
			);
			continue;
		}
		out.push(group);
	}
	return out;
}

function detectIndent(text: string): string {
	const m = /\n([ \t]+)"/.exec(text);
	return m ? m[1] : "  ";
}

function serialize(root: JsonObject, original: string | null): string {
	const src = original ?? "";
	let out = JSON.stringify(root, null, original ? detectIndent(src) : 2);
	if (src.includes("\r\n")) out = out.replace(/\n/g, "\r\n");
	// New files end with a newline; existing files keep what they had.
	if (original === null || /\n\s*$/.test(src)) {
		out += src.includes("\r\n") ? "\r\n" : "\n";
	}
	return out;
}

/** True when the text contains at least one hook entry of ours. */
export function hasPhingooJsonHooks(text: string | null): boolean {
	if (!text) return false;
	try {
		const root: unknown = JSON.parse(text);
		if (!isObject(root) || !isObject(root.hooks)) return false;
		return Object.values(root.hooks).some(
			(groups) =>
				Array.isArray(groups) &&
				groups.some(
					(g) =>
						isObject(g) && Array.isArray(g.hooks) && g.hooks.some(isOurHook),
				),
		);
	} catch {
		return false;
	}
}

export function planJsonHooks(
	text: string | null,
	spec: JsonHookSpec,
	action: HookInstallAction,
): EditPlan {
	const empty = text === null || text.trim() === "";
	if (empty && action === "uninstall") return { ok: true, after: text };
	let root: unknown;
	try {
		root = empty ? {} : JSON.parse(text);
	} catch (err) {
		return {
			ok: false,
			error: `not valid JSON (${err instanceof Error ? err.message : String(err)})`,
		};
	}
	if (!isObject(root)) {
		return { ok: false, error: "top level is not a JSON object" };
	}
	if (root.hooks !== undefined && !isObject(root.hooks)) {
		return { ok: false, error: '"hooks" is not an object' };
	}
	const before = root.hooks ?? {};
	// Other values under "hooks" (Qwen's `disabled` list, Codex's `state`
	// table) are settings, not event lists, and are carried over untouched.
	// An event we must edit has to be a list, though.
	for (const entry of spec.entries) {
		const current = before[entry.event];
		if (current !== undefined && !Array.isArray(current)) {
			return { ok: false, error: `"hooks.${entry.event}" is not an array` };
		}
	}

	const hooks: JsonObject = {};
	const wanted = new Map(spec.entries.map((e) => [e.event, e]));
	const done = new Set<string>();
	for (const [event, groups] of Object.entries(before)) {
		if (!Array.isArray(groups)) {
			hooks[event] = groups;
			continue;
		}
		const entry = action === "install" ? wanted.get(event) : undefined;
		const desired: Json | null = entry
			? ({
					...(entry.matcher !== undefined ? { matcher: entry.matcher } : {}),
					hooks: [entry.hook as Json],
				} as JsonObject)
			: null;
		// Already exactly what we want, exactly once: leave the array alone
		// (order included), so a second install changes nothing.
		const ours = groups.filter(
			(g) => isObject(g) && Array.isArray(g.hooks) && g.hooks.some(isOurHook),
		);
		if (desired && ours.length === 1 && deepEqual(ours[0], desired)) {
			hooks[event] = groups;
			done.add(event);
			continue;
		}
		const kept = stripOurs(groups);
		if (desired) {
			kept.push(desired);
			done.add(event);
		}
		// An event list that only ever held our hook goes away with it.
		if (kept.length === 0 && groups.length > 0) continue;
		hooks[event] = kept;
	}
	if (action === "install") {
		for (const entry of spec.entries) {
			if (done.has(entry.event)) continue;
			hooks[entry.event] = [
				{
					...(entry.matcher !== undefined ? { matcher: entry.matcher } : {}),
					hooks: [entry.hook as Json],
				},
			];
		}
	}

	const next: JsonObject = {};
	let placed = false;
	for (const [k, v] of Object.entries(root)) {
		if (k === "hooks") {
			placed = true;
			// A "hooks" object we emptied is removed; one the user left empty stays.
			if (Object.keys(hooks).length === 0 && Object.keys(before).length > 0) {
				continue;
			}
			next.hooks = hooks;
		} else {
			next[k] = v;
		}
	}
	if (!placed && Object.keys(hooks).length > 0) next.hooks = hooks;

	if (deepEqual(next, root)) return { ok: true, after: text };
	return { ok: true, after: serialize(next, empty ? null : text) };
}
