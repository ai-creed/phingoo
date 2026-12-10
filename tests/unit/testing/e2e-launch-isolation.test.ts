import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
	dropInheritedE2eSeam,
	dropInheritedUserDataPath,
} from "../../e2e/fixtures/user-data-env.js";

// Bug: docs/bugreports/bug-memory-insights-defaults-to-empty-run.md. An e2e
// launch that can reach the developer's real userData writes into their real
// settings and insights store. The guard fails closed: every launch call
// (`x.launch()`, `x["launch"]()`, or a runtime-computed member of the
// Playwright Electron launcher) must pass an object literal with no spread or
// runtime-computed key, whose `env` is an object literal ending, after every
// spread or runtime-computed key, in `PHINGOO_E2E: "1"`. With that flag main
// uses the launch's own non-empty PHINGOO_USER_DATA_PATH or a fresh temp
// folder (electron/main/e2e-user-data.ts), and global-setup removes any
// PHINGOO_USER_DATA_PATH (or legacy AI14ALL_USER_DATA_PATH) the runner
// inherited, so `...process.env` cannot
// carry the real path in. A path whose value only exists at runtime (a fixture
// spread, a computed string) is checked at the launch boundary instead: main
// exits rather than start an e2e launch on the real userData folder or inside
// it (tests/unit/electron/e2e-user-data.test.ts). Any other reference to
// `launch` (an alias, `.call`, a destructured binding) is refused outright.
const E2E_DIR = resolve("tests/e2e");

/** A computed key whose value only exists at runtime: it may name any property. */
const UNKNOWN_KEY = Symbol("unknown key");

function propName(
	p: ts.ObjectLiteralElementLike,
): string | typeof UNKNOWN_KEY | null {
	if (!("name" in p) || !p.name) return null;
	const name = ts.isComputedPropertyName(p.name) ? p.name.expression : p.name;
	if (
		ts.isIdentifier(name) ||
		ts.isStringLiteral(name) ||
		ts.isNoSubstitutionTemplateLiteral(name) ||
		ts.isNumericLiteral(name)
	) {
		// `[x]` reads the variable x, not the name "x".
		return ts.isIdentifier(name) && name !== p.name ? UNKNOWN_KEY : name.text;
	}
	return ts.isComputedPropertyName(p.name) ? UNKNOWN_KEY : null;
}

/** True when `PHINGOO_E2E: "1"` is the final word on the flag in `env`. */
function envIsolates(env: ts.Expression): boolean {
	if (!ts.isObjectLiteralExpression(env)) return false;
	let isolated = false;
	for (const p of env.properties) {
		const name = ts.isSpreadAssignment(p) ? UNKNOWN_KEY : propName(p);
		if (name === UNKNOWN_KEY) isolated = false;
		else if (name === "PHINGOO_E2E")
			isolated =
				ts.isPropertyAssignment(p) &&
				ts.isStringLiteral(p.initializer) &&
				p.initializer.text === "1";
	}
	return isolated;
}

/** True when `opts` is a spread-free literal whose single `env` isolates. */
function optionsIsolate(opts: ts.Expression | undefined): boolean {
	if (!opts || !ts.isObjectLiteralExpression(opts)) return false;
	// A spread or computed key could replace `env`; a shorthand or method hides
	// its value.
	if (!opts.properties.every(ts.isPropertyAssignment)) return false;
	if (opts.properties.some((p) => propName(p) === UNKNOWN_KEY)) return false;
	const envs = opts.properties.filter((p) => propName(p) === "env");
	return (
		envs.length === 1 &&
		envIsolates((envs[0] as ts.PropertyAssignment).initializer)
	);
}

/** `(x)` and `((x))` are `x`. */
function unparen(node: ts.Expression): ts.Expression {
	return ts.isParenthesizedExpression(node) ? unparen(node.expression) : node;
}

/** The text of a literal key or member argument, else null. */
function literalText(node: ts.Node): string | null {
	return ts.isStringLiteral(node) ||
		ts.isNoSubstitutionTemplateLiteral(node) ||
		ts.isNumericLiteral(node)
		? node.text
		: null;
}

/**
 * The member a `.x` or `[x]` access reads; UNKNOWN_KEY when `[x]` is only
 * known at runtime (it may be `launch`); null for any other node.
 */
function memberName(node: ts.Node): string | typeof UNKNOWN_KEY | null {
	if (ts.isPropertyAccessExpression(node)) return node.name.text;
	if (ts.isElementAccessExpression(node))
		return literalText(node.argumentExpression) ?? UNKNOWN_KEY;
	return null;
}

/** The key a destructuring element reads: `{ launch }`, `{ ["launch"]: x }`. */
function bindingKey(el: ts.BindingElement): string | typeof UNKNOWN_KEY | null {
	const key = el.propertyName ?? el.name;
	if (ts.isIdentifier(key)) return key.text;
	if (ts.isComputedPropertyName(key))
		return literalText(key.expression) ?? UNKNOWN_KEY;
	return literalText(key);
}

/**
 * `line:col` of every launch in `source` that may use real userData: a call
 * through `launch` (dotted, bracketed, or a runtime-computed member that may
 * be `launch`) whose options do not isolate, and any other reference to
 * `launch` (an alias, `.call`, a destructured binding), whose eventual call
 * the guard cannot check.
 */
function unisolatedLaunches(source: string, fileName = "x.ts"): string[] {
	const sf = ts.createSourceFile(
		fileName,
		source,
		ts.ScriptTarget.Latest,
		true,
	);
	const bad: string[] = [];
	const flag = (node: ts.Node): void => {
		const { line, character } = sf.getLineAndCharacterOfPosition(
			node.getStart(sf),
		);
		bad.push(`${line + 1}:${character + 1}`);
	};
	// Names bound to Playwright's Electron launcher: `_electron` and whatever
	// it is imported as. A runtime-computed member of one may be `launch`; one
	// of any other object (`openSurface[surface]()`) is an ordinary call.
	const launchers = new Set(["electron", "_electron"]);
	for (const st of sf.statements) {
		const named = ts.isImportDeclaration(st)
			? st.importClause?.namedBindings
			: undefined;
		if (named && ts.isNamedImports(named))
			for (const el of named.elements)
				if ((el.propertyName ?? el.name).text === "_electron")
					launchers.add(el.name.text);
	}
	const isLauncher = (node: ts.Expression): boolean => {
		const e = unparen(node);
		return (
			(ts.isIdentifier(e) && launchers.has(e.text)) ||
			memberName(e) === "_electron"
		);
	};
	// Callees already checked through their call.
	const checked = new Set<ts.Node>();
	const visit = (node: ts.Node): void => {
		if (ts.isCallExpression(node)) {
			const callee = unparen(node.expression);
			const name = memberName(callee);
			if (
				name === "launch" ||
				(name === UNKNOWN_KEY &&
					isLauncher((callee as ts.ElementAccessExpression).expression))
			) {
				checked.add(callee);
				if (!optionsIsolate(node.arguments[0])) flag(node);
			}
		} else if (memberName(node) === "launch" && !checked.has(node)) {
			flag(node);
		} else if (
			ts.isBindingElement(node) &&
			ts.isObjectBindingPattern(node.parent) &&
			bindingKey(node) === "launch"
		) {
			flag(node);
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

	it('accepts PHINGOO_E2E: "1" after every spread, with or without a path', () => {
		expect(
			unisolatedLaunches(launch('{ ...process.env, PHINGOO_E2E: "1" }')),
		).toEqual([]);
		expect(
			unisolatedLaunches(
				launch(
					'{ ...process.env, ...a.env, PHINGOO_USER_DATA_PATH: dir, PHINGOO_E2E: "1" }',
				),
			),
		).toEqual([]);
	});

	it("rejects a launch with no env, a non-literal env or only spreads", () => {
		expect(unisolatedLaunches("electron.launch({ args: [] });")).toEqual([
			"1:1",
		]);
		expect(unisolatedLaunches("electron.launch(opts);")).toEqual(["1:1"]);
		expect(unisolatedLaunches("electron.launch();")).toEqual(["1:1"]);
		expect(unisolatedLaunches(launch("env"))).toHaveLength(1);
		expect(
			unisolatedLaunches(launch("{ ...process.env, ...stub.env }")),
		).toHaveLength(1);
	});

	it("rejects a userData path without the flag, empty or undefined included", () => {
		for (const path of ["dir", '""', "undefined"]) {
			expect(
				unisolatedLaunches(
					launch(`{ ...process.env, PHINGOO_USER_DATA_PATH: ${path} }`),
				),
			).toHaveLength(1);
		}
	});

	it("rejects a flag that a later env spread can override", () => {
		expect(
			unisolatedLaunches(launch('{ PHINGOO_E2E: "1", ...process.env }')),
		).toHaveLength(1);
	});

	it("rejects an options spread, shorthand env or a second env property", () => {
		const env = '{ ...process.env, PHINGOO_E2E: "1" }';
		expect(
			unisolatedLaunches(`electron.launch({ env: ${env}, ...opts });`),
		).toHaveLength(1);
		expect(
			unisolatedLaunches(`electron.launch({ ...opts, env: ${env} });`),
		).toHaveLength(1);
		expect(unisolatedLaunches("electron.launch({ env });")).toHaveLength(1);
		expect(
			unisolatedLaunches(
				`electron.launch({ env: ${env}, env: { ...process.env } });`,
			),
		).toHaveLength(1);
	});

	it("rejects a computed env key that may override the flag", () => {
		for (const key of ["[key]", "[`PHINGOO_${x}`]", '["PHINGOO_E2E"]']) {
			expect(
				unisolatedLaunches(
					launch(`{ ...process.env, PHINGOO_E2E: "1", ${key}: "0" }`),
				),
			).toHaveLength(1);
		}
	});

	it("accepts a computed key that is a literal other than the flag", () => {
		expect(
			unisolatedLaunches(
				launch('{ ...process.env, ["OTHER"]: "x", PHINGOO_E2E: "1" }'),
			),
		).toEqual([]);
		expect(
			unisolatedLaunches(
				launch('{ ...process.env, PHINGOO_E2E: "1", ["OTHER"]: "x" }'),
			),
		).toEqual([]);
	});

	it("accepts a computed flag key that spells the flag as a literal", () => {
		expect(
			unisolatedLaunches(launch('{ ...process.env, ["PHINGOO_E2E"]: "1" }')),
		).toEqual([]);
	});

	it("rejects a computed options key that may replace env", () => {
		const env = '{ ...process.env, PHINGOO_E2E: "1" }';
		for (const key of ["[k]", '["env"]']) {
			expect(
				unisolatedLaunches(
					`electron.launch({ env: ${env}, ${key}: { ...process.env } });`,
				),
			).toHaveLength(1);
		}
	});

	it('rejects PHINGOO_E2E set to anything but "1"', () => {
		for (const value of ["flag", '"0"', '""', "undefined"]) {
			expect(
				unisolatedLaunches(launch(`{ ...process.env, PHINGOO_E2E: ${value} }`)),
			).toHaveLength(1);
		}
	});

	it("checks a bracket-form launch call like a dotted one", () => {
		const env = '{ ...process.env, PHINGOO_E2E: "1" }';
		for (const callee of ['electron["launch"]', "electron[`launch`]"]) {
			expect(
				unisolatedLaunches(`${callee}({ args: ["out/main/index.js"] });`),
			).toEqual(["1:1"]);
			expect(unisolatedLaunches(`${callee}({ env: ${env} });`)).toEqual([]);
		}
	});

	it("checks a call through a runtime-computed member as a possible launch", () => {
		const env = '{ ...process.env, PHINGOO_E2E: "1" }';
		expect(unisolatedLaunches("electron[method]({ args: [] });")).toEqual([
			"1:1",
		]);
		expect(unisolatedLaunches(`electron[method]({ env: ${env} });`)).toEqual(
			[],
		);
		// Whatever the launcher is imported as.
		expect(
			unisolatedLaunches(
				'import { _electron as app } from "@playwright/test";\napp[method]({ args: [] });',
			),
		).toEqual(["2:1"]);
		// A literal member that is not `launch`, or a computed member of an
		// object that is not the launcher, is an ordinary call.
		expect(unisolatedLaunches('page["click"]("x");')).toEqual([]);
		expect(unisolatedLaunches("await openSurface[surface]();")).toEqual([]);
	});

	it("rejects launch reached without a direct, checkable call", () => {
		for (const source of [
			"const start = electron.launch;",
			'const start = electron["launch"];',
			"electron.launch.call(electron, opts);",
			"const { launch } = electron;",
			'const { ["launch"]: start } = electron;',
		]) {
			expect(unisolatedLaunches(source)).toHaveLength(1);
		}
	});

	it("checks each launch, not the file: a comment or sibling launch does not count", () => {
		const source = [
			'// PHINGOO_E2E: "1" is set below',
			launch('{ ...process.env, PHINGOO_E2E: "1" }'),
			launch("{ ...process.env, PHINGOO_E2E_PICK_PATH: repo }"),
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

describe("e2e global setup", () => {
	it("drops a userData path the runner inherited from the shell", () => {
		const env: NodeJS.ProcessEnv = {
			AI14ALL_USER_DATA_PATH: "/Users/me/Library/Application Support/ai-14all",
			PHINGOO_USER_DATA_PATH: "/Users/me/Library/Application Support/Phingoo",
			PATH: "/bin",
		};
		dropInheritedUserDataPath(env);
		expect(env).toEqual({ PATH: "/bin" });
	});

	it("drops migration seam paths the runner inherited from the shell", () => {
		const env: NodeJS.ProcessEnv = {
			PHINGOO_E2E_APPDATA_PATH: "/Users/me/Library/Application Support",
			PHINGOO_E2E_HOME_PATH: "/Users/me",
			PHINGOO_E2E_LEGACY_RUNNING: "1",
			PHINGOO_E2E_AUTO_ACK_NOTICES: "1",
			PHINGOO_E2E_PICK_PATH: "/repo",
			PATH: "/bin",
		};
		dropInheritedE2eSeam(env);
		expect(env).toEqual({ PHINGOO_E2E_PICK_PATH: "/repo", PATH: "/bin" });
	});
});
