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
