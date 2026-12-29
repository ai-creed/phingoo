// Finds the JSON in a text of any kind: prose, logs, or JSON that was put into a
// string of other JSON. The same data written as code counts too.

const ESCAPE = /\\(?:u([0-9a-f]{4})|(["'`\\/nrt]))/gi;
const NAMED: Record<string, string> = { n: "\n", r: "\r", t: "\t" };
/** Each text that JSON is put into escapes it once more. */
const MOST_ESCAPES = 8;

/** The text, then the same with its escapes undone once, twice and so on. */
export function withEscapesUndone(text: string): string[] {
	const all = [text];
	while (all.length <= MOST_ESCAPES) {
		const last = all[all.length - 1]!;
		const undone = last.replace(ESCAPE, (_, code?: string, char = "") =>
			code
				? String.fromCharCode(Number.parseInt(code, 16))
				: (NAMED[char] ?? char),
		);
		if (undone === last) break;
		all.push(undone);
	}
	return all;
}

/** A string in any quotes, a number, or a word: code quotes few of its names. */
const ATOM = /(["'`])(?:(?!\1)[^\\]|\\.)*\1|[\w$.+-]+/sy;
const SPACE = /\s*/y;

type Found<T> = { value: T; end: number };

/** Every object and list in the text, the inner ones before those around them. */
export function jsonIn(text: string): object[] {
	return [...jsonAt(text).values()];
}

/** The same by the place where each begins. */
export function jsonAt(text: string): Map<number, object> {
	const found = new Map<number, Found<object>>();
	// From the end, so that what a list holds is known when its start is reached:
	// no part is read twice, however deep it lies.
	for (let at = text.length - 1; at >= 0; at--) {
		const one = text[at] === "{" || text[at] === "[" ? readFrom(at) : null;
		if (one) found.set(at, one);
	}
	return new Map([...found].map(([at, one]) => [at, one.value]));

	function skip(at: number): number {
		SPACE.lastIndex = at;
		SPACE.test(text);
		return SPACE.lastIndex;
	}

	function atom(at: number): Found<unknown> | null {
		ATOM.lastIndex = at;
		const raw = ATOM.exec(text)?.[0];
		if (raw === undefined) return null;
		const end = at + raw.length;
		try {
			return { value: JSON.parse(raw), end };
		} catch {
			// Code, or a string with a line break, now that its escapes are undone.
			return { value: raw.replace(/^["'`]|["'`]$/g, ""), end };
		}
	}

	function readFrom(start: number): Found<object> | null {
		const isObject = text[start] === "{";
		const close = isObject ? "}" : "]";
		const items: [string, unknown][] = [];
		let at = skip(start + 1);
		while (text[at] !== close) {
			if (items.length > 0) {
				if (text[at] !== ",") return null;
				at = skip(at + 1);
				if (text[at] === close) break;
			}
			let key = String(items.length);
			if (isObject) {
				const name = atom(at);
				if (!name) return null;
				at = skip(name.end);
				if (text[at] !== ":") return null;
				at = skip(at + 1);
				key = String(name.value);
			}
			const item = found.get(at) ?? atom(at);
			if (!item) return null;
			items.push([key, item.value]);
			at = skip(item.end);
		}
		const value = isObject
			? Object.fromEntries(items)
			: items.map(([, item]) => item);
		return { value, end: at + 1 };
	}
}
