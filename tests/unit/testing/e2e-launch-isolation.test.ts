import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// Bug: docs/bugreports/bug-memory-insights-defaults-to-empty-run.md. An e2e
// launch whose env does not isolate userData writes into the developer's real
// settings and insights store. Every `<x>.launch({ env: {...} })` call must set
// AI14ALL_E2E: "1" (main then picks a temp userData) or its own
// AI14ALL_USER_DATA_PATH, after the last spread so nothing spread later can
// override it.
const E2E_DIR = resolve("tests/e2e");
const ISOLATING = new Set(["AI14ALL_E2E", "AI14ALL_USER_DATA_PATH"]);

function propName(p: ts.ObjectLiteralElementLike): string | null {
	if (!("name" in p) || !p.name) return null;
	if (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) return p.name.text;
	return null;
}

/** True when the last isolating property follows every spread in `env`. */
function envIsolates(env: ts.Expression): boolean {
	if (!ts.isObjectLiteralExpression(env)) return false;
	let isolated = false;
	for (const p of env.properties) {
		if (ts.isSpreadAssignment(p)) {
			isolated = false;
			continue;
		}
		const name = propName(p);
		if (name === null || !ISOLATING.has(name)) continue;
		if (name === "AI14ALL_USER_DATA_PATH") isolated = true;
		else
			isolated =
				ts.isPropertyAssignment(p) &&
				ts.isStringLiteral(p.initializer) &&
				p.initializer.text === "1";
	}
	return isolated;
}

/** `line:col` of every `.launch(...)` call in `source` that does not isolate userData. */
function unisolatedLaunches(source: string, fileName = "x.ts"): string[] {
	const sf = ts.createSourceFile(
		fileName,
		source,
		ts.ScriptTarget.Latest,
		true,
	);
	const bad: string[] = [];
	const visit = (node: ts.Node): void => {
		if (
			ts.isCallExpression(node) &&
			ts.isPropertyAccessExpression(node.expression) &&
			node.expression.name.text === "launch"
		) {
			const [opts] = node.arguments;
			const env =
				opts && ts.isObjectLiteralExpression(opts)
					? opts.properties.find(
							(p): p is ts.PropertyAssignment =>
								ts.isPropertyAssignment(p) && propName(p) === "env",
						)
					: undefined;
			if (!env || !envIsolates(env.initializer)) {
				const { line, character } = sf.getLineAndCharacterOfPosition(
					node.getStart(sf),
				);
				bad.push(`${line + 1}:${character + 1}`);
			}
		}
		ts.forEachChild(node, visit);
	};
	visit(sf);
	return bad;
}

function tsFiles(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
		const path = join(dir, e.name);
		if (e.isDirectory()) return tsFiles(path);
		return e.name.endsWith(".ts") ? [path] : [];
	});
}

describe("unisolatedLaunches", () => {
	const launch = (env: string) =>
		`await electron.launch({ args: ["out/main/index.js"], env: ${env} });`;

	it("accepts the e2e flag or an explicit userData path after the spreads", () => {
		expect(
			unisolatedLaunches(launch(`{ ...process.env, AI14ALL_E2E: "1" }`)),
		).toEqual([]);
		expect(
			unisolatedLaunches(
				launch(`{ ...process.env, ...a.env, AI14ALL_USER_DATA_PATH: dir }`),
			),
		).toEqual([]);
	});

	it("rejects a launch with no env, a non-literal env or only spreads", () => {
		expect(unisolatedLaunches(`electron.launch({ args: [] });`)).toEqual([
			"1:1",
		]);
		expect(unisolatedLaunches(`electron.launch(opts);`)).toEqual(["1:1"]);
		expect(unisolatedLaunches(launch("env"))).toHaveLength(1);
		expect(
			unisolatedLaunches(launch("{ ...process.env, ...stub.env }")),
		).toHaveLength(1);
	});

	it("rejects an isolating property that a later spread can override", () => {
		expect(
			unisolatedLaunches(launch(`{ AI14ALL_E2E: "1", ...process.env }`)),
		).toHaveLength(1);
	});

	it('rejects AI14ALL_E2E set to anything but "1"', () => {
		expect(
			unisolatedLaunches(launch(`{ ...process.env, AI14ALL_E2E: flag }`)),
		).toHaveLength(1);
	});

	it("checks each launch, not the file: a comment or sibling launch does not count", () => {
		const source = [
			"// AI14ALL_USER_DATA_PATH is set below",
			launch(`{ ...process.env, AI14ALL_USER_DATA_PATH: dir }`),
			launch(`{ ...process.env, AI14ALL_E2E_PICK_PATH: repo }`),
		].join("\n");
		expect(unisolatedLaunches(source)).toEqual(["3:7"]);
	});
});

describe("e2e launch isolation", () => {
	it("every app launch under tests/e2e, helpers included, isolates its userData", () => {
		const leaking = tsFiles(E2E_DIR).flatMap((file) =>
			unisolatedLaunches(readFileSync(file, "utf8"), file).map(
				(at) => `${relative(E2E_DIR, file)}:${at}`,
			),
		);
		expect(leaking).toEqual([]);
	});
});
