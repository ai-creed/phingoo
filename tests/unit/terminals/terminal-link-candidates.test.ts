import { describe, expect, it } from "vitest";
import {
	classifyCandidate,
	extractLinkCandidates,
	joinWrappedRows,
} from "../../../src/features/terminals/logic/terminal-link-candidates";

describe("extractLinkCandidates", () => {
	it.each([
		["see src/app/App.tsx for it", ["see", "src/app/App.tsx", "for", "it"]],
		["at ./README.md:58", ["at", "./README.md"]],
		["(src/a.ts:12:7)", ["src/a.ts"]],
		["--- a/src/x.ts", ["---", "a/src/x.ts"]],
		["/Users/me/repo/src/x.ts:3", ["/Users/me/repo/src/x.ts"]],
		[
			"edit .env.local, Makefile and LICENSE.",
			["edit", ".env.local", "Makefile", "and", "LICENSE"],
		],
		["this and/or that", ["this", "and/or", "that"]],
		["run 42 then café.ts", ["run", "42", "then", "café.ts"]],
		["https://example.com/a/b.html .. .", []],
	])("extractLinkCandidates(%j) texts", (line, want) =>
		expect(extractLinkCandidates(line).map((c) => c.text)).toEqual(want),
	);

	it("parses the position suffix and keeps it out of text", () => {
		expect(extractLinkCandidates("x src/a.ts:12:7 y")[1]).toEqual({
			text: "src/a.ts",
			start: 2,
			end: 15,
			line: 12,
			column: 7,
		});
		expect(extractLinkCandidates("./README.md:58")[0]).toMatchObject({
			text: "./README.md",
			line: 58,
			column: null,
		});
	});

	it("keeps a position-less token whose wrapping punctuation was trimmed", () => {
		expect(extractLinkCandidates('("src/a.ts"),')[0]).toEqual({
			text: "src/a.ts",
			start: 2,
			end: 10,
			line: null,
			column: null,
		});
	});

	it("drops a token that is only wrapping punctuation", () => {
		expect(extractLinkCandidates("() ... ,;")).toEqual([]);
	});
});

describe("classifyCandidate", () => {
	const root = "/Users/me/repo";
	it.each([
		["README.md", [{ kind: "name", value: "README.md" }]],
		["Makefile", [{ kind: "name", value: "Makefile" }]],
		["42", [{ kind: "name", value: "42" }]],
		["café.ts", [{ kind: "name", value: "café.ts" }]],
		["./README.md", [{ kind: "path", value: "README.md" }]],
		["src/a.ts", [{ kind: "path", value: "src/a.ts" }]],
		[
			"a/src/x.ts",
			[
				{ kind: "path", value: "a/src/x.ts" },
				{ kind: "path", value: "src/x.ts" },
			],
		],
		[
			"b/src/x.ts",
			[
				{ kind: "path", value: "b/src/x.ts" },
				{ kind: "path", value: "src/x.ts" },
			],
		],
		["/Users/me/repo/src/x.ts", [{ kind: "path", value: "src/x.ts" }]],
		["/Users/me/repository/x.ts", []],
		["/etc/hosts", []],
		["../../etc/hosts", []],
		["src/../lib/x.ts", [{ kind: "path", value: "lib/x.ts" }]],
		["src/../../x.ts", []],
		["./", []],
	])("classifyCandidate(%j)", (text, want) =>
		expect(classifyCandidate(text, root)).toEqual(want),
	);

	it.each([["C:/Windows/x.ts"], ["a\0b"], [""], ["/Users/me/repo/"]])(
		"never yields an item the IPC schema would reject: %j",
		(text) => expect(classifyCandidate(text, root)).toEqual([]),
	);

	it("sends no absolute path when the worktree root is empty", () => {
		expect(classifyCandidate("/etc/hosts", "")).toEqual([]);
		expect(classifyCandidate("/etc/hosts", "/")).toEqual([]);
		expect(classifyCandidate("src/a.ts", "")).toEqual([
			{ kind: "path", value: "src/a.ts" },
		]);
	});

	it("treats a backslash as a separator so a name never carries one", () => {
		expect(classifyCandidate("src\\a.ts", root)).toEqual([
			{ kind: "path", value: "src/a.ts" },
		]);
	});

	it("sends only the relative form of an absolute path, without an a/ expansion", () => {
		expect(classifyCandidate("/Users/me/repo/a/x.ts", root)).toEqual([
			{ kind: "path", value: "a/x.ts" },
		]);
	});
});

describe("joinWrappedRows", () => {
	it("joins a soft-wrapped run and reports row offsets", () => {
		const rows = [
			{ text: "see src/app/", isWrapped: false },
			{ text: "App.tsx now", isWrapped: true },
			{ text: "next", isWrapped: false },
		];
		expect(joinWrappedRows(rows, 1)).toEqual({
			text: "see src/app/App.tsx now",
			firstRow: 0,
			rowOffsets: [0, 12],
		});
	});

	it("starts at the asked row's own run when it is not wrapped", () => {
		const rows = [
			{ text: "one", isWrapped: false },
			{ text: "two", isWrapped: false },
		];
		expect(joinWrappedRows(rows, 1)).toEqual({
			text: "two",
			firstRow: 1,
			rowOffsets: [0],
		});
	});
});
