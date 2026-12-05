// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	assertAbsentInConfig,
	parseClaudeMcpList,
	parseCodexMcpListJson,
	probeRegistration,
	readConfigRegistrations,
	removeAndConfirmAbsent,
	runCliWith,
	type CliResult,
	type ListSpec,
	type RunCli,
} from "../../../services/review/agent-skill-installer/registration-probe.js";

const GET = ["mcp", "get", "ai-14all"];
const LIST_ARGS = ["mcp", "list"];

function ok(stdout = "", code = 0, stderr = ""): CliResult {
	return { code, stdout, stderr };
}

function fakeRun(handlers: Record<string, CliResult | Error>): RunCli {
	return async (args) => {
		const h = handlers[args[1]];
		if (!h) throw new Error(`unexpected ${args.join(" ")}`);
		if (h instanceof Error) throw h;
		return h;
	};
}

const lineList: ListSpec = {
	args: LIST_ARGS,
	parse: (s) => s.split("\n").filter(Boolean),
};

describe("probeRegistration", () => {
	it("present when get exits 0", async () => {
		const run = fakeRun({ get: ok() });
		expect((await probeRegistration(run, "ai-14all", GET, lineList)).kind).toBe(
			"present",
		);
	});
	it("absent when get fails and list does not name it", async () => {
		const run = fakeRun({ get: ok("", 1), list: ok("other\n") });
		expect((await probeRegistration(run, "ai-14all", GET, lineList)).kind).toBe(
			"absent",
		);
	});
	it("indeterminate when list fails, detail has stderr", async () => {
		const run = fakeRun({ get: ok("", 1), list: ok("", 1, "boom") });
		const r = await probeRegistration(run, "ai-14all", GET, lineList);
		expect(r.kind).toBe("indeterminate");
		expect(r.detail).toContain("boom");
	});
	it("detail never dangles when list stderr is empty", async () => {
		const run = fakeRun({ get: ok("", 1), list: ok("", 2) });
		const r = await probeRegistration(run, "ai-14all", GET, lineList);
		expect(r.detail).toBe("list exited 2: (no output)");
	});
	it("indeterminate when get rejects", async () => {
		const run = fakeRun({ get: new Error("spawn ENOENT") });
		const r = await probeRegistration(run, "ai-14all", GET, lineList);
		expect(r.kind).toBe("indeterminate");
		expect(r.detail).toContain("ENOENT");
	});
	it("present when get fails but list names it", async () => {
		const run = fakeRun({ get: ok("", 1), list: ok("ai-14all\n") });
		expect((await probeRegistration(run, "ai-14all", GET, lineList)).kind).toBe(
			"present",
		);
	});
	it("indeterminate when list is unparsable", async () => {
		const run = fakeRun({ get: ok("", 1), list: ok("x") });
		const spec: ListSpec = { args: LIST_ARGS, parse: () => null };
		expect((await probeRegistration(run, "ai-14all", GET, spec)).kind).toBe(
			"indeterminate",
		);
	});
	it("never absent on unrecognised Claude output", async () => {
		const run = fakeRun({ get: ok("", 1), list: ok("Welcome\n") });
		const spec: ListSpec = { args: LIST_ARGS, parse: parseClaudeMcpList };
		expect((await probeRegistration(run, "ai-14all", GET, spec)).kind).toBe(
			"indeterminate",
		);
	});
});

describe("runCliWith", () => {
	let dir: string;
	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), "probe-"));
	});
	afterEach(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	it("rejects on timeout so the probe is indeterminate", async () => {
		const script = join(dir, "slow.sh");
		await writeFile(script, "#!/bin/sh\nsleep 5\n");
		await chmod(script, 0o755);
		const run = runCliWith(script, { timeoutMs: 100 });
		await expect(run(["x"])).rejects.toBeDefined();
		const r = await probeRegistration(run, "ai-14all", GET, lineList);
		expect(r.kind).toBe("indeterminate");
	});
	it("resolves non-zero exits with code, stdout, stderr", async () => {
		const script = join(dir, "fail.sh");
		await writeFile(script, "#!/bin/sh\necho out\necho err >&2\nexit 3\n");
		await chmod(script, 0o755);
		expect(await runCliWith(script)([])).toEqual({
			code: 3,
			stdout: "out\n",
			stderr: "err\n",
		});
	});
	it("rejects when the binary is missing", async () => {
		await expect(runCliWith(join(dir, "nope"))([])).rejects.toBeDefined();
	});
});

describe("parseClaudeMcpList", () => {
	it("parses names", () => {
		expect(
			parseClaudeMcpList(
				"Checking MCP server health…\n\nai-14all: http://127.0.0.1:1/mcp (HTTP) - ✓ Connected\ncortex: npx x - ✗ Failed\n",
			),
		).toEqual(["ai-14all", "cortex"]);
	});
	it("recognises the empty listing", () => {
		expect(
			parseClaudeMcpList(
				"No MCP servers configured. Use `claude mcp add` to add a server.\n",
			),
		).toEqual([]);
	});
	it("parses a warning status line", () => {
		expect(
			parseClaudeMcpList("foo: http://y (HTTP) - ⚠ Needs authentication\n"),
		).toEqual(["foo"]);
	});
	it("rejects error lines without a health suffix", () => {
		expect(parseClaudeMcpList("Error: failed to read config\n")).toBeNull();
	});
	it("fails closed", () => {
		expect(parseClaudeMcpList("")).toBeNull();
		expect(parseClaudeMcpList("Welcome to the new MCP manager\n")).toBeNull();
		expect(
			parseClaudeMcpList("cortex: npx x\nsomething unexpected\n"),
		).toBeNull();
	});
});

describe("parseCodexMcpListJson", () => {
	it("handles array, object, and junk", () => {
		expect(parseCodexMcpListJson('[{"name":"ai-14all"}]')).toEqual([
			"ai-14all",
		]);
		expect(parseCodexMcpListJson('{"ai-14all":{}}')).toEqual(["ai-14all"]);
		expect(parseCodexMcpListJson('"oops"')).toBeNull();
		expect(parseCodexMcpListJson("not json")).toBeNull();
		expect(parseCodexMcpListJson("[1]")).toBeNull();
	});
});

describe("readConfigRegistrations / assertAbsentInConfig", () => {
	let dir: string;
	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), "cfg-"));
	});
	afterEach(async () => {
		await rm(dir, { recursive: true, force: true });
	});
	async function file(name: string, content: string): Promise<string> {
		const p = join(dir, name);
		await writeFile(p, content);
		return p;
	}

	it("reads Claude json", async () => {
		const path = await file("a.json", '{"mcpServers":{"ai-14all":{}}}');
		expect(
			await readConfigRegistrations({ kind: "claude-json", path }),
		).toEqual({
			kind: "ok",
			names: ["ai-14all"],
		});
		const p2 = await file("b.json", "{}");
		expect(
			await readConfigRegistrations({ kind: "claude-json", path: p2 }),
		).toEqual({ kind: "ok", names: [] });
	});
	it("reads Codex toml bare and quoted keys", async () => {
		for (const body of [
			'[mcp_servers.ai-14all]\nurl = "x"',
			'[mcp_servers."ai-14all"]\nurl = "x"',
		]) {
			const path = await file("c.toml", body);
			expect(
				await readConfigRegistrations({ kind: "codex-toml", path }),
			).toEqual({
				kind: "ok",
				names: ["ai-14all"],
			});
		}
		const path = await file("d.toml", 'model = "x"');
		expect(await readConfigRegistrations({ kind: "codex-toml", path })).toEqual(
			{
				kind: "ok",
				names: [],
			},
		);
	});
	it("reads ezio json", async () => {
		const path = await file("e.json", '{"mcpServers":{"phingoo":{}}}');
		expect(
			await readConfigRegistrations({ kind: "ezio-mcp-json", path }),
		).toEqual({ kind: "ok", names: ["phingoo"] });
	});
	it("missing and unreadable", async () => {
		expect(
			await readConfigRegistrations({
				kind: "claude-json",
				path: join(dir, "nope.json"),
			}),
		).toEqual({ kind: "missing" });
		const bad = await file("bad.json", "{oops");
		expect(
			(await readConfigRegistrations({ kind: "claude-json", path: bad })).kind,
		).toBe("unreadable");
		for (const body of ["null", "[]", '"s"']) {
			const p = await file("top.json", body);
			expect(
				(await readConfigRegistrations({ kind: "claude-json", path: p })).kind,
			).toBe("unreadable");
		}
		const badToml = await file("bad.toml", "= = =");
		expect(
			(await readConfigRegistrations({ kind: "codex-toml", path: badToml }))
				.kind,
		).toBe("unreadable");
	});
	it("assertAbsentInConfig", async () => {
		const missing = { kind: "claude-json" as const, path: join(dir, "x.json") };
		await expect(
			assertAbsentInConfig(missing, ["ai-14all"], "Claude Code"),
		).resolves.toBeUndefined();
		const empty = {
			kind: "claude-json" as const,
			path: await file("empty.json", "{}"),
		};
		await expect(
			assertAbsentInConfig(empty, ["ai-14all"], "Claude Code"),
		).resolves.toBeUndefined();
		const listed = {
			kind: "claude-json" as const,
			path: await file("l.json", '{"mcpServers":{"ai-14all":{}}}'),
		};
		await expect(
			assertAbsentInConfig(listed, ["ai-14all"], "Claude Code"),
		).rejects.toThrow(
			`Couldn't confirm the registrations were removed from Claude Code: the CLI is not available and ${listed.path} lists ai-14all`,
		);
		const bad = {
			kind: "claude-json" as const,
			path: await file("u.json", "{oops"),
		};
		await expect(
			assertAbsentInConfig(bad, ["ai-14all"], "Claude Code"),
		).rejects.toThrow(/is unreadable: /);
	});
});

describe("removeAndConfirmAbsent", () => {
	const base = {
		providerName: "Claude Code",
		label: "old ai-14all",
		name: "ai-14all",
		removeArgs: ["mcp", "remove", "ai-14all"],
		getArgs: GET,
		list: lineList,
	};
	it("resolves when absent", async () => {
		const run = fakeRun({ remove: ok("", 1), get: ok("", 1), list: ok("x\n") });
		await expect(removeAndConfirmAbsent(run, base)).resolves.toBeUndefined();
	});
	it("throws when present", async () => {
		const run = fakeRun({ remove: ok(), get: ok() });
		await expect(removeAndConfirmAbsent(run, base)).rejects.toThrow(
			"Couldn't confirm the old ai-14all registration was removed from Claude Code: it is still registered",
		);
	});
	it("throws when only remove rejects, without probing", async () => {
		const run = fakeRun({
			remove: new Error("spawn EACCES"),
			get: ok("", 1),
			list: ok("x\n"),
		});
		await expect(removeAndConfirmAbsent(run, base)).rejects.toThrow(
			"Couldn't confirm the old ai-14all registration was removed from Claude Code: spawn EACCES",
		);
	});
	it("throws when the probe is indeterminate", async () => {
		const run = fakeRun({ remove: ok(), get: new Error("ENOENT") });
		await expect(removeAndConfirmAbsent(run, base)).rejects.toThrow(
			/^Couldn't confirm the old ai-14all registration was removed from Claude Code: .*ENOENT/,
		);
	});
});
