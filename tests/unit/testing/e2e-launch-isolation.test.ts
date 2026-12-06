import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Bug: docs/bugreports/bug-memory-insights-defaults-to-empty-run.md. An e2e
// launch without AI14ALL_E2E=1 or its own AI14ALL_USER_DATA_PATH writes into
// the developer's real userData (settings, insights store).
const E2E_DIR = resolve("tests/e2e");
const ISOLATED = /AI14ALL_E2E:\s*"1"|AI14ALL_USER_DATA_PATH/;

function specFiles(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
		const path = join(dir, e.name);
		if (e.isDirectory()) return specFiles(path);
		return /\.(test|spec)\.ts$/.test(e.name) ? [path] : [];
	});
}

/** The file's text plus that of every relative module it imports, transitively. */
function withLocalImports(file: string, seen = new Set<string>()): string {
	if (seen.has(file)) return "";
	seen.add(file);
	const text = readFileSync(file, "utf8");
	const imports = [...text.matchAll(/from\s+"(\.{1,2}\/[^"]+)"/g)].map((m) => {
		const target = resolve(dirname(file), m[1]!);
		return target.endsWith(".ts")
			? target
			: `${target.replace(/\.js$/, "")}.ts`;
	});
	return [
		text,
		...imports.map((t) => {
			try {
				return withLocalImports(t, seen);
			} catch {
				return "";
			}
		}),
	].join("\n");
}

describe("e2e launch isolation", () => {
	it("every e2e file that launches the app isolates its userData", () => {
		const leaking = specFiles(E2E_DIR).filter((file) => {
			const text = readFileSync(file, "utf8");
			return (
				/electron\.launch\(/.test(text) &&
				!ISOLATED.test(withLocalImports(file))
			);
		});
		expect(leaking).toEqual([]);
	});
});
