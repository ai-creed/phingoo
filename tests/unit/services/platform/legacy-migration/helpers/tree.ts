import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/** Relative POSIX path -> utf8 content; directories (even empty) map to "<dir>". */
export function snapshotTree(root: string): Record<string, string> {
	const out: Record<string, string> = {};
	const walk = (dir: string, prefix: string): void => {
		for (const name of readdirSync(dir).sort()) {
			const abs = join(dir, name);
			const rel = prefix ? `${prefix}/${name}` : name;
			if (statSync(abs).isDirectory()) {
				out[rel] = "<dir>";
				walk(abs, rel);
			} else {
				out[rel] = readFileSync(abs, "utf8");
			}
		}
	};
	walk(root, "");
	return out;
}
