import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";

export const ROOT = resolve(__dirname, "../../..");

export function sourceFiles(...folders: string[]): string[] {
	return folders.flatMap((folder) =>
		readdirSync(join(ROOT, folder), { recursive: true, withFileTypes: true })
			.filter((e) => e.isFile() && /\.(?:[cm]?[jt]sx?)$/.test(e.name))
			.map((e) => join(e.parentPath, e.name)),
	);
}

/** Static, dynamic, `require` and re-export specifiers. */
export function importsOf(source: string): string[] {
	return ts
		.preProcessFile(source, true, true)
		.importedFiles.map((f) => f.fileName);
}
