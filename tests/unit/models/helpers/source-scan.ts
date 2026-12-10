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

// The TypeScript source with its comments cut out and everything else left
// exactly as written: types, strings and template literals all survive, so a
// name still present afterwards is in code, not in a comment.
//
// Comments are found from the parsed syntax tree, not by pattern: a comment can
// only sit in the trivia before or after a token, so the ranges are read at
// each token's boundaries. Text that merely looks like a comment inside a
// string or template literal is part of a token and is never reported.
export function withoutComments(content: string): string {
	const source = ts.createSourceFile(
		"scan.ts",
		content,
		ts.ScriptTarget.ESNext,
		false,
		ts.ScriptKind.TS,
	);
	const ranges = new Map<number, number>();
	const collect = (found: ts.CommentRange[] | undefined) => {
		for (const range of found ?? []) {
			ranges.set(range.pos, range.end);
		}
	};
	const visit = (node: ts.Node) => {
		const children = node.getChildren(source);
		if (children.length === 0) {
			collect(ts.getLeadingCommentRanges(content, node.getFullStart()));
			collect(ts.getTrailingCommentRanges(content, node.getEnd()));
			return;
		}
		for (const child of children) {
			visit(child);
		}
	};
	visit(source);

	let result = "";
	let cursor = 0;
	for (const [pos, end] of [...ranges].sort((a, b) => a[0] - b[0])) {
		result += content.slice(cursor, pos);
		cursor = end;
	}
	return result + content.slice(cursor);
}
