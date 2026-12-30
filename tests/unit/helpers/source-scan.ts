import { readdirSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import ts from "typescript";

export const ROOT = resolve(__dirname, "../../..");

export function sourceFiles(...folders: string[]): string[] {
	return folders.flatMap((folder) =>
		readdirSync(join(ROOT, folder), { recursive: true, withFileTypes: true })
			.filter((e) => e.isFile() && /\.(?:[cm]?[jt]sx?)$/.test(e.name))
			.map((e) => join(e.parentPath, e.name)),
	);
}

function walk(file: string, source: string, visit: (node: ts.Node) => void) {
	const each = (node: ts.Node) => {
		visit(node);
		ts.forEachChild(node, each);
	};
	each(ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true));
}

/** The last name of a callee: `WebSocket` for `new globalThis.WebSocket()`. */
function calleeName(node: ts.Expression): string {
	if (ts.isIdentifier(node)) return node.text;
	return ts.isPropertyAccessExpression(node) ? node.name.text : "";
}

/** `null` when the node loads no module, `undefined` when it computes which. */
function specifierOf(node: ts.Node): string | null | undefined {
	let target: ts.Node | undefined;
	if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
		target = node.moduleSpecifier;
		if (!target) return null;
	} else if (ts.isExternalModuleReference(node)) {
		target = node.expression;
	} else if (ts.isImportTypeNode(node)) {
		target = ts.isLiteralTypeNode(node.argument)
			? node.argument.literal
			: node.argument;
	} else if (
		ts.isCallExpression(node) &&
		(node.expression.kind === ts.SyntaxKind.ImportKeyword ||
			ts.isMetaProperty(node.expression) ||
			calleeName(node.expression) === "require")
	) {
		target = node.arguments[0];
	} else {
		return null;
	}
	return target && ts.isStringLiteralLike(target) ? target.text : undefined;
}

/** Static, dynamic, `require`, type and re-export specifiers. */
export function importsOf(source: string, file = "source.ts"): string[] {
	const found: string[] = [];
	walk(file, source, (node) => {
		const spec = specifierOf(node);
		if (typeof spec === "string") found.push(spec);
	});
	return found;
}

const LOCAL_ONLY = /^(\.|node:fs$|node:fs\/promises$|node:path$)/;
const CAPTURE_STORE =
	/^(\.|node:fs$|node:fs\/promises$|node:path$|better-sqlite3$)/;
const RUNTIME = "services/attention";
const OUTSIDE_RUNTIME = [
	"services/pty-inspect/pty-mirror.js",
	"shared/env/read-env.js",
];
const FORBIDDEN_CALLS = ["fetch", "eval", "getBuiltinModule"];

/** What a runtime module at repo-relative or absolute `file` may not do. */
export function runtimeViolations(file: string, source: string): string[] {
	const path = resolve(ROOT, file);
	const allowed = path.endsWith(join("shadow", "capture-store.ts"))
		? CAPTURE_STORE
		: LOCAL_ONLY;
	const inside = resolve(ROOT, RUNTIME) + sep;
	const outside = OUTSIDE_RUNTIME.map((o) => resolve(ROOT, o));
	const found: string[] = [];
	walk(path, source, (node) => {
		const spec = specifierOf(node);
		if (spec === undefined) found.push("computed module specifier");
		if (typeof spec === "string") {
			const target = resolve(dirname(path), spec);
			if (
				!allowed.test(spec) ||
				(spec.startsWith(".") &&
					!target.startsWith(inside) &&
					!outside.includes(target))
			) {
				found.push(`import of ${spec}`);
			}
		}
		if (
			ts.isCallExpression(node) &&
			FORBIDDEN_CALLS.includes(calleeName(node.expression))
		) {
			found.push(`${calleeName(node.expression)}(`);
		}
		if (
			ts.isNewExpression(node) &&
			calleeName(node.expression) === "WebSocket"
		) {
			found.push("new WebSocket(");
		}
	});
	if (source.includes("child_process")) found.push("child_process");
	return found;
}

const TOOLS = "scripts/attention-eval";
// Stands for a part of a string that is only known at run time.
const HOLE = "\0";

/** The text a string expression builds, or `null` if it is not one. */
function fold(node: ts.Node): string | null {
	if (ts.isStringLiteralLike(node)) return node.text;
	if (ts.isParenthesizedExpression(node)) return fold(node.expression);
	if (ts.isTemplateExpression(node)) {
		return node.templateSpans.reduce(
			(text, span) =>
				text + (fold(span.expression) ?? HOLE) + span.literal.text,
			node.head.text,
		);
	}
	if (
		ts.isBinaryExpression(node) &&
		node.operatorToken.kind === ts.SyntaxKind.PlusToken
	) {
		const left = fold(node.left);
		const right = fold(node.right);
		return left === null && right === null
			? null
			: (left ?? HOLE) + (right ?? HOLE);
	}
	return null;
}

/** Whether an unknown part of a path under `scripts/` could name the tools. */
function mayReachTools(text: string): boolean {
	return [...text.matchAll(/(?:^|[/\0])scripts\/([^/\0]*)\0/g)].some((m) =>
		"attention-eval".startsWith(m[1] as string),
	);
}

/** The ways a module at `file` could load the evaluation tools. */
export function toolReferences(file: string, source: string): string[] {
	const path = resolve(ROOT, file);
	const found = new Set<string>();
	walk(path, source, (node) => {
		const spec = specifierOf(node);
		if (spec && resolve(dirname(path), spec).includes(`/${TOOLS}`)) {
			found.add(spec);
		}
		const text = fold(node);
		if (text !== null && (text.includes(TOOLS) || mayReachTools(text))) {
			found.add(text.replaceAll(HOLE, "${…}"));
		}
		const parts = ts.isCallExpression(node)
			? node.arguments
			: ts.isArrayLiteralExpression(node)
				? node.elements
				: null;
		const joined = parts?.map((p) => fold(p) ?? HOLE).join("/");
		if (joined?.includes(TOOLS)) found.add(joined.replaceAll(HOLE, "${…}"));
	});
	return [...found];
}
