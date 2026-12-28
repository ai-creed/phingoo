import { describe, expect, it } from "vitest";
import { importsOf, runtimeViolations, toolReferences } from "./source-scan";

const RUNTIME = "services/attention/screen/x.ts";

describe("importsOf", () => {
	it.each([
		'export * as ns from "x";',
		'export type * as ns from "x";',
		'import defer * as ns from "x";',
		'import ns = require("x");',
		'type T = import("x").T;',
		"const m = await import(`x`);",
	])("reads %s", (source) => expect(importsOf(source)).toEqual(["x"]));
});

describe("runtimeViolations", () => {
	it.each([
		'export * as ns from "ws";',
		'export type * as ns from "ws";',
		'import defer * as ns from "ws";',
		'import { a } from "../../../electron/main/ipc.js";',
		'export { a } from "../../git/git-service.js";',
		'import a from "./../../pty-inspect/other.js";',
		"await import(name);",
		'await import("./" + name);',
		"require(name);",
		'new WebSocket("ws://h");',
		'new globalThis.WebSocket("ws://h");',
		'process.getBuiltinModule("node:http");',
		'fetch("http://h");',
		'eval("1");',
		'import cp from "node:child_process";',
	])("rejects %s", (source) =>
		expect(runtimeViolations(RUNTIME, source)).not.toEqual([]),
	);

	it("allows local files and the listed outside modules", () => {
		const source = [
			'import { readFileSync } from "node:fs";',
			'import { readEnv } from "../../../shared/env/read-env.js";',
			'import type { A } from "../types.js";',
			'import type { PtyMirror } from "../../pty-inspect/pty-mirror.js";',
			'await import("./lines.js");',
		].join("\n");
		expect(runtimeViolations(RUNTIME, source)).toEqual([]);
	});

	it("lets only the capture store use the database", () => {
		const source = 'import Database from "better-sqlite3";';
		expect(runtimeViolations(RUNTIME, source)).not.toEqual([]);
		expect(
			runtimeViolations("services/attention/shadow/capture-store.ts", source),
		).toEqual([]);
	});
});

describe("toolReferences", () => {
	const APP = "services/git/x.ts";
	it.each([
		'import a from "../../scripts/attention-eval/lib/score.js";',
		'export * as ns from "../../scripts/attention-eval/lib/score.js";',
		'await import("../../scripts/" + "attention-eval/lib/score.js");',
		'const p = root + "/scripts/" + ("attention-" + "eval/cli.ts");',
		"await import(`../../scripts/${dir}/x.js`);",
		"await import(`../../scripts/attention-${kind}/x.js`);",
		'join(root, "scripts", "attention-eval", "cli.ts");',
		'const parts = ["scripts", "attention-eval"];',
	])("finds %s", (source) =>
		expect(toolReferences(APP, source)).not.toEqual([]),
	);

	it.each([
		'join(userData, "attention-eval");',
		"const p = `${userData}/attention-eval/${name}`;",
		'const p = "scripts/" + "ci/check.mjs";',
		"const p = `scripts/ci/${name}.mjs`;",
		"const p = `javascripts/${name}`;",
	])("allows %s", (source) => expect(toolReferences(APP, source)).toEqual([]));
});
