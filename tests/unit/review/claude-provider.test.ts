// @vitest-environment node
//
// Builder-check (spec 5.6.1a), recorded 2026-12-05 against Claude Code 2.1.336:
//   `claude mcp get <missing>` -> exit 1, stderr/stdout prose ("No MCP server named ...").
//   `claude mcp list`          -> exit 0 even with a failing SessionEnd hook; prints a
//                                 "Checking MCP server health…" line, then lines such as
//                                 `ai-14all: http://127.0.0.1:51266/mcp (HTTP) - ✔ Connected`,
//                                 `... - ⊘ Disabled for this project ...`, `... - ! Needs authentication`
//                                 and `... - - Not configured`.
//   The real status markers (✔ ⊘ ! -) do NOT match parseClaudeMcpList's recognised
//   `✓|✗|⚠` format, so a populated listing is always "unrecognised". Per the brief's
//   fallback the provider therefore never relies on `mcp list`: a non-zero `get` is only
//   trusted after the user-scope `mcpServers` of ~/.claude.json provably lacks the name.
//   The parser is deliberately not relaxed.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
	access,
	mkdir,
	mkdtemp,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ClaudeProvider } from "../../../services/review/agent-skill-installer/claude-provider.js";
import type { CliResult } from "../../../services/review/agent-skill-installer/registration-probe.js";
import {
	BUNDLED_SKILL_IDS,
	LEGACY_SKILL_IDS,
	type BundledSkill,
} from "../../../services/review/agent-skill-installer/skill-asset.js";

const URL = "http://127.0.0.1:51234";
const REVIEW = "phingoo-fix-review";
const STATUS = "phingoo-session-status";
const SKILLS: BundledSkill[] = [
	{ id: REVIEW, content: "review body" },
	{ id: STATUS, content: "status body" },
];

const ok = (stdout = ""): CliResult => ({ code: 0, stdout, stderr: "" });
const fail = (code = 1, stderr = ""): CliResult => ({
	code,
	stdout: "",
	stderr,
});

type Responder = (
	args: string[],
) => CliResult | Promise<CliResult | undefined> | undefined;

describe("ClaudeProvider", () => {
	let dir: string;
	let calls: string[][];

	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), "claude-prov-"));
		calls = [];
	});
	afterEach(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	const skillPath = (id: string, file = "SKILL.md") =>
		join(dir, ".claude", "skills", id, file);
	const exists = (p: string) =>
		access(p).then(
			() => true,
			() => false,
		);
	const sub = (args: string[]) => args.slice(0, 2).join(" ");
	const writeConfig = (text: string) =>
		writeFile(join(dir, ".claude.json"), text, "utf-8");
	const registered = (...names: string[]) =>
		writeConfig(
			JSON.stringify({
				mcpServers: Object.fromEntries(
					names.map((n) => [n, { type: "http", url: "http://x" }]),
				),
			}),
		);

	function makeProvider(
		opts: {
			cli?: boolean | (() => Promise<boolean>);
			respond?: Responder;
		} = {},
	) {
		return new ClaudeProvider({
			home: dir,
			cliPath: "claude",
			isCliAvailable:
				typeof opts.cli === "function"
					? opts.cli
					: async () => opts.cli !== false,
			runCli: async (args) => {
				calls.push(args);
				const custom = await opts.respond?.(args);
				if (custom) return custom;
				if (args[1] === "get") return fail(1);
				if (args[1] === "list") {
					return ok("No MCP servers configured. Use `claude mcp add`.\n");
				}
				return ok();
			},
		});
	}

	const installInput = (skills = SKILLS) => ({
		serverName: "phingoo",
		legacyServerName: "ai-14all",
		url: URL,
		skills,
		legacySkillIds: LEGACY_SKILL_IDS,
	});
	const uninstallInput = {
		serverName: "phingoo",
		legacyServerName: "ai-14all",
		skillIds: BUNDLED_SKILL_IDS,
		legacySkillIds: LEGACY_SKILL_IDS,
	};

	async function seedLegacy(id: string, extra?: Record<string, string>) {
		await mkdir(join(dir, ".claude", "skills", id), { recursive: true });
		await writeFile(skillPath(id), "legacy", "utf-8");
		for (const [name, body] of Object.entries(extra ?? {})) {
			const p = skillPath(id, name);
			await mkdir(join(p, ".."), { recursive: true });
			await writeFile(p, body, "utf-8");
		}
	}

	/** Install must abort before touching Phingoo: nothing mentions it, no add. */
	function expectUntouched() {
		expect(calls.some((c) => c.includes("phingoo"))).toBe(false);
		expect(calls.some((c) => c[1] === "add")).toBe(false);
	}

	describe("installSkills", () => {
		it("clears legacy, then registers before any Phingoo skill exists", async () => {
			let skillsAtAdd: boolean | null = null;
			const provider = makeProvider({
				respond: async (args) => {
					if (args[1] === "add") {
						skillsAtAdd = await exists(skillPath(REVIEW));
					}
					return undefined;
				},
			});
			await provider.installSkills(installInput());
			expect(calls).toEqual([
				["mcp", "remove", "--scope", "user", "ai-14all"],
				["mcp", "get", "ai-14all"],
				["mcp", "remove", "--scope", "user", "phingoo"],
				[
					"mcp",
					"add",
					"--transport",
					"http",
					"--scope",
					"user",
					"phingoo",
					URL,
				],
			]);
			expect(skillsAtAdd).toBe(false);
			expect(await readFile(skillPath(REVIEW), "utf-8")).toBe("review body");
			expect(await readFile(skillPath(STATUS), "utf-8")).toBe("status body");
		});

		it("throws without writing when the CLI is absent", async () => {
			const provider = makeProvider({ cli: false });
			await expect(provider.installSkills(installInput())).rejects.toThrow(
				/claude CLI is not available/,
			);
			expect(calls).toEqual([]);
			expect(await exists(skillPath(REVIEW))).toBe(false);
		});

		it("removes SKILL.md-only legacy dirs", async () => {
			for (const id of LEGACY_SKILL_IDS) await seedLegacy(id);
			await makeProvider().installSkills(installInput());
			for (const id of LEGACY_SKILL_IDS) {
				expect(await exists(join(dir, ".claude", "skills", id))).toBe(false);
			}
		});

		it("keeps user files in legacy dirs while removing SKILL.md", async () => {
			const id = LEGACY_SKILL_IDS[0];
			await seedLegacy(id, { "evals/x.json": "{}" });
			await makeProvider().installSkills(installInput());
			expect(await exists(skillPath(id))).toBe(false);
			expect(await readFile(skillPath(id, "evals/x.json"), "utf-8")).toBe("{}");
		});

		it("removes a legacy SKILL.md regardless of its version, keeping notes.md", async () => {
			const id = LEGACY_SKILL_IDS[0];
			await seedLegacy(id, { "notes.md": "mine" });
			await writeFile(skillPath(id), "---\nversion: 9.9.9\n---\n", "utf-8");
			await makeProvider().installSkills(installInput());
			expect(await exists(skillPath(id))).toBe(false);
			expect(await readFile(skillPath(id, "notes.md"), "utf-8")).toBe("mine");
		});

		it("aborts untouched when legacy is still registered after remove (get succeeds)", async () => {
			const id = LEGACY_SKILL_IDS[0];
			await seedLegacy(id);
			const provider = makeProvider({
				respond: (args) => (args[1] === "get" ? ok() : undefined),
			});
			await expect(provider.installSkills(installInput())).rejects.toThrow(
				/Couldn't confirm the old ai-14all registration was removed from Claude Code/,
			);
			expect(await exists(skillPath(id))).toBe(true);
			expect(await exists(skillPath(REVIEW))).toBe(false);
			expectUntouched();
		});

		it("aborts untouched when get fails but ~/.claude.json still lists the legacy server", async () => {
			const id = LEGACY_SKILL_IDS[0];
			await seedLegacy(id);
			await registered("ai-14all");
			await expect(
				makeProvider().installSkills(installInput()),
			).rejects.toThrow(
				/Couldn't confirm the old ai-14all registration was removed from Claude Code: it is still registered/,
			);
			expect(await exists(skillPath(id))).toBe(true);
			expectUntouched();
		});

		it("fails closed when get fails and ~/.claude.json is unreadable", async () => {
			const id = LEGACY_SKILL_IDS[0];
			await seedLegacy(id);
			await writeConfig("{ not json");
			await expect(
				makeProvider().installSkills(installInput()),
			).rejects.toThrow(/Couldn't confirm the old ai-14all registration/);
			expect(await exists(skillPath(id))).toBe(true);
			expectUntouched();
		});

		it("proceeds when get fails and ~/.claude.json lacks the legacy server", async () => {
			await registered("something-else");
			await makeProvider().installSkills(installInput());
			expect(calls.some((c) => c[1] === "add")).toBe(true);
		});

		it("never consults `mcp list`, so an unrecognised listing cannot block or pass the check", async () => {
			const provider = makeProvider({
				respond: (args) =>
					args[1] === "list"
						? ok("Welcome to the new MCP manager\n")
						: undefined,
			});
			await provider.installSkills(installInput());
			expect(calls.some((c) => c[1] === "list")).toBe(false);
		});

		it("aborts when remove rejects", async () => {
			const provider = makeProvider({
				respond: (args) =>
					args[1] === "remove" && args[4] === "ai-14all"
						? Promise.reject(new Error("spawn claude EACCES"))
						: undefined,
			});
			await expect(provider.installSkills(installInput())).rejects.toThrow(
				/Couldn't confirm the old ai-14all registration.*EACCES/,
			);
			expectUntouched();
		});

		it("aborts when get rejects (ENOENT)", async () => {
			const provider = makeProvider({
				respond: (args) => {
					if (args[1] === "get") {
						return Promise.reject(new Error("spawn claude ENOENT"));
					}
					return undefined;
				},
			});
			await expect(provider.installSkills(installInput())).rejects.toThrow(
				/ENOENT/,
			);
			expectUntouched();
		});

		it("throws and writes no Phingoo skills when add fails", async () => {
			const provider = makeProvider({
				respond: (args) =>
					args[1] === "add" ? fail(1, "add exploded") : undefined,
			});
			await expect(provider.installSkills(installInput())).rejects.toThrow(
				"add exploded",
			);
			expect(await exists(skillPath(REVIEW))).toBe(false);
		});

		it("falls back to a generic message when add fails silently", async () => {
			const provider = makeProvider({
				respond: (args) => (args[1] === "add" ? fail(1) : undefined),
			});
			await expect(provider.installSkills(installInput())).rejects.toThrow(
				"claude mcp add failed",
			);
		});

		it("throws but keeps the registration when a later skill write fails", async () => {
			// A file where the status skill dir should be makes its write fail.
			await mkdir(join(dir, ".claude", "skills"), { recursive: true });
			await writeFile(
				join(dir, ".claude", "skills", STATUS),
				"blocker",
				"utf-8",
			);
			await expect(
				makeProvider().installSkills(installInput()),
			).rejects.toThrow(/Couldn't write skills: phingoo-session-status/);
			expect(await readFile(skillPath(REVIEW), "utf-8")).toBe("review body");
			expect(calls.some((c) => c[1] === "add")).toBe(true);
			expect(
				calls.some((c) => sub(c) === "mcp remove" && c[4] === "phingoo"),
			).toBe(true);
		});
	});

	describe("uninstall", () => {
		it("removes both skill generations and confirms both registrations absent", async () => {
			await seedLegacy(LEGACY_SKILL_IDS[0]);
			await seedLegacy(BUNDLED_SKILL_IDS[0]);
			await expect(
				makeProvider().uninstall(uninstallInput),
			).resolves.toBeUndefined();
			expect(await exists(skillPath(LEGACY_SKILL_IDS[0]))).toBe(false);
			expect(await exists(skillPath(BUNDLED_SKILL_IDS[0]))).toBe(false);
			expect(calls).toEqual([
				["mcp", "remove", "--scope", "user", "phingoo"],
				["mcp", "get", "phingoo"],
				["mcp", "remove", "--scope", "user", "ai-14all"],
				["mcp", "get", "ai-14all"],
			]);
		});

		it("preserves user files while removing SKILL.md", async () => {
			await seedLegacy(BUNDLED_SKILL_IDS[0], { "evals/evals.json": "{}" });
			await makeProvider().uninstall(uninstallInput);
			expect(await exists(skillPath(BUNDLED_SKILL_IDS[0]))).toBe(false);
			expect(
				await readFile(
					skillPath(BUNDLED_SKILL_IDS[0], "evals/evals.json"),
					"utf-8",
				),
			).toBe("{}");
		});

		it("succeeds when skill directories are missing", async () => {
			await expect(
				makeProvider().uninstall(uninstallInput),
			).resolves.toBeUndefined();
		});

		it("throws the Phingoo probe message when phingoo is still registered, after removing skills", async () => {
			await seedLegacy(BUNDLED_SKILL_IDS[0]);
			const provider = makeProvider({
				respond: (args) =>
					args[1] === "get" && args[2] === "phingoo" ? ok() : undefined,
			});
			await expect(provider.uninstall(uninstallInput)).rejects.toThrow(
				/Couldn't confirm the Phingoo registration was removed from Claude Code/,
			);
			expect(await exists(skillPath(BUNDLED_SKILL_IDS[0]))).toBe(false);
		});

		it("throws when ~/.claude.json is unreadable (indeterminate); skills still removed", async () => {
			await seedLegacy(BUNDLED_SKILL_IDS[0]);
			await writeConfig("{ not json");
			await expect(makeProvider().uninstall(uninstallInput)).rejects.toThrow(
				/Couldn't confirm the Phingoo registration/,
			);
			expect(await exists(skillPath(BUNDLED_SKILL_IDS[0]))).toBe(false);
		});

		it("throws when get fails but the config still lists the server", async () => {
			await registered("phingoo");
			await expect(makeProvider().uninstall(uninstallInput)).rejects.toThrow(
				/Couldn't confirm the Phingoo registration was removed from Claude Code: it is still registered/,
			);
		});

		it("joins errors for both registrations with '; '", async () => {
			const provider = makeProvider({
				respond: (args) => (args[1] === "get" ? ok() : undefined),
			});
			await expect(provider.uninstall(uninstallInput)).rejects.toThrow(
				/Phingoo registration.*; Couldn't confirm the old ai-14all registration/,
			);
		});

		it("collects a rejecting isCliAvailable instead of letting it escape; skills still removed", async () => {
			await seedLegacy(BUNDLED_SKILL_IDS[0]);
			const provider = makeProvider({
				cli: () => Promise.reject(new Error("detect exploded")),
			});
			await expect(provider.uninstall(uninstallInput)).rejects.toThrow(
				"detect exploded",
			);
			expect(await exists(skillPath(BUNDLED_SKILL_IDS[0]))).toBe(false);
			expect(calls).toEqual([]);
		});

		it("without the CLI, throws when ~/.claude.json lists the legacy server; skills still removed", async () => {
			await seedLegacy(LEGACY_SKILL_IDS[0]);
			await registered("ai-14all");
			await expect(
				makeProvider({ cli: false }).uninstall(uninstallInput),
			).rejects.toThrow(/Claude Code.*ai-14all/);
			expect(await exists(skillPath(LEGACY_SKILL_IDS[0]))).toBe(false);
			expect(calls).toEqual([]);
		});

		it("without the CLI, resolves when ~/.claude.json is missing", async () => {
			await expect(
				makeProvider({ cli: false }).uninstall(uninstallInput),
			).resolves.toBeUndefined();
		});

		it("without the CLI, resolves when ~/.claude.json lacks both servers", async () => {
			await registered("other");
			await expect(
				makeProvider({ cli: false }).uninstall(uninstallInput),
			).resolves.toBeUndefined();
		});

		it("without the CLI, throws when ~/.claude.json is unparsable", async () => {
			await writeConfig("{ not json");
			await expect(
				makeProvider({ cli: false }).uninstall(uninstallInput),
			).rejects.toThrow(/unreadable/);
		});
	});
});
