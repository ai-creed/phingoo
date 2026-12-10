import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import ts from "typescript";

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

// The text of every line that holds a use of `pattern`, trimmed, in order.
export function nameLines(content: string, pattern: RegExp): string[] {
	const once = new RegExp(pattern.source, pattern.flags.replace("g", ""));
	return content
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => once.test(line));
}

// The TypeScript source as the compiler emits it with comments removed.
// String and template literal contents survive, so a name that is still
// present afterwards is in code, not in a comment. Type-only syntax is erased
// too, so pair this with nameUses to pin the total count.
export function withoutComments(content: string): string {
	return ts.transpileModule(content, {
		compilerOptions: {
			removeComments: true,
			target: ts.ScriptTarget.ESNext,
			module: ts.ModuleKind.ESNext,
		},
	}).outputText;
}
