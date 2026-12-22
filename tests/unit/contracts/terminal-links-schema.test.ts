import { describe, expect, it } from "vitest";
import { ResolveTerminalLinksSchema } from "../../../shared/contracts/commands.js";

const parse = (candidates: unknown[]) =>
	ResolveTerminalLinksSchema.safeParse({
		workspaceId: "w",
		worktreeId: "t",
		candidates,
	});

describe("ResolveTerminalLinksSchema", () => {
	it.each([
		[{ kind: "path", value: "/etc/hosts" }],
		[{ kind: "path", value: "C:\\x" }],
		[{ kind: "path", value: "a/../../b" }],
		[{ kind: "path", value: "a\0b" }],
		[{ kind: "name", value: "a/b" }],
		[{ kind: "name", value: ".." }],
		[{ kind: "path", value: "" }],
	])("rejects the whole request for %o", (bad) => {
		expect(parse([{ kind: "path", value: "ok/file.ts" }, bad]).success).toBe(
			false,
		);
	});

	it.each([
		[{ kind: "path", value: "\\share\\x" }],
		[{ kind: "path", value: "a\\..\\b" }],
		[{ kind: "path", value: ".." }],
		[{ kind: "name", value: "a\\b" }],
		[{ kind: "name", value: "a\0b" }],
		[{ kind: "name", value: "." }],
		[{ kind: "name", value: "" }],
		[
			{ kind: "path", value: "x" },
			{ kind: "other", value: "y" },
		],
	])("rejects further bad input %o", (...bad) => {
		expect(parse(bad).success).toBe(false);
	});

	it("rejects a missing id", () => {
		expect(
			ResolveTerminalLinksSchema.safeParse({
				workspaceId: "",
				worktreeId: "t",
				candidates: [],
			}).success,
		).toBe(false);
	});

	it("accepts relative paths, bare names and 200 candidates", () => {
		expect(
			parse([
				{ kind: "path", value: "src/a.ts" },
				{ kind: "path", value: "./a/b.ts" },
				{ kind: "path", value: "..hidden/file" },
				{ kind: "name", value: "Makefile" },
				{ kind: "name", value: "café.ts" },
				{ kind: "name", value: "..." },
			]).success,
		).toBe(true);
		const many = Array.from({ length: 200 }, (_, index) => ({
			kind: "name" as const,
			value: `file-${index}.ts`,
		}));
		expect(parse(many).success).toBe(true);
	});
});
