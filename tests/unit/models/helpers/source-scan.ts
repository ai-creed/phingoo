import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

// `pattern` must not carry the `g` flag: `test` would become stateful.
export function findHits(
	rootDir: string,
	dirs: string[],
	pattern: RegExp,
): string[] {
	const hits: string[] = [];
	const walk = (dir: string) => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const full = join(dir, entry.name);
			if (entry.isDirectory()) {
				walk(full);
			} else if (entry.isFile()) {
				const rel = relative(rootDir, full).split(sep).join("/");
				const content = readFileSync(full).toString("latin1");
				if (pattern.test(rel) || pattern.test(content)) {
					hits.push(rel);
				}
			}
		}
	};
	for (const dir of dirs) {
		walk(join(rootDir, dir));
	}
	return hits.sort();
}

// Every use of `pattern` in `content`, in order, each widened to the whole
// whitespace-delimited token around it. Comparing the result to an exact list
// pins both how many uses a file has and what each one is attached to.
export function nameUses(content: string, pattern: RegExp): string[] {
	const flags = pattern.flags.includes("g")
		? pattern.flags
		: `${pattern.flags}g`;
	const uses: string[] = [];
	for (const match of content.matchAll(new RegExp(pattern.source, flags))) {
		const start = match.index;
		const end = start + match[0].length;
		const head = /\S*$/.exec(content.slice(0, start))?.[0] ?? "";
		const tail = /^\S*/.exec(content.slice(end))?.[0] ?? "";
		uses.push(head + match[0] + tail);
	}
	return uses;
}
