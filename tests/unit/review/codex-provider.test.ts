// @vitest-environment node
//
// Builder-check (spec 5.6.1a), recorded against codex-cli 0.164.0:
//   `codex mcp get <missing>`   -> exit 1, stderr "Error: No MCP server named '<name>' found."
//   `codex mcp list --json`     -> exit 0, stdout a JSON array of objects with a string `name`
//                                  (plus enabled/transport/...); `[]` shape when none registered.
// The provider never matches the error text: a non-zero `get` is only trusted after
// `list --json` parses and lacks the name.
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

import { CodexProvider } from "../../../services/review/agent-skill-installer/codex-provider.js";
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

describe("CodexProvider", () => {
	let dir: string;
	let calls: string[][];

	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), "codex-prov-"));
		calls = [];
	});
	afterEach(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	const skillPath = (id: string, file = "SKILL.md") =>
		join(dir, ".codex", "skills", id, file);
	const exists = (p: string) =>
		access(p).then(
			() => true,
			() => false,
		);
	const sub = (args: string[]) => args.slice(0, 2).join(" ");

	function makeProvider(
		opts: { cli?: boolean | Error; respond?: Responder } = {},
	) {
		return new CodexProvider({
			home: dir,
			cliPath: "codex",
			isCliAvailable: async () => {
				if (opts.cli instanceof Error) throw opts.cli;
				return opts.cli ?? true;
			},
			runCli: async (args) => {
				calls.push(args);
				const custom = await opts.respond?.(args);
				if (custom) return custom;
				if (args[1] === "get") return fail(1);
				if (args[1] === "list") return ok("[]");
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
		await mkdir(join(dir, ".codex", "skills", id), { recursive: true });
		await writeFile(skillPath(id), "legacy", "utf-8");
		for (const [name, body] of Object.entries(extra ?? {})) {
			const p = skillPath(id, name);
			await mkdir(join(p, ".."), { recursive: true });
			await writeFile(p, body, "utf-8");
		}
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
				["mcp", "remove", "ai-14all"],
				["mcp", "get", "ai-14all"],
				["mcp", "list", "--json"],
				["mcp", "remove", "phingoo"],
				["mcp", "add", "--url", URL, "phingoo"],
			]);
			expect(skillsAtAdd).toBe(false);
			expect(await readFile(skillPath(REVIEW), "utf-8")).toBe("review body");
			expect(await readFile(skillPath(STATUS), "utf-8")).toBe("status body");
		});

		it("throws without writing when the CLI is absent", async () => {
			const provider = makeProvider({ cli: false });
			await expect(provider.installSkills(installInput())).rejects.toThrow(
				/codex CLI is not available/,
			);
			expect(calls).toEqual([]);
			expect(await exists(skillPath(REVIEW))).toBe(false);
		});

		it("removes SKILL.md-only legacy dirs", async () => {
			for (const id of LEGACY_SKILL_IDS) await seedLegacy(id);
			await makeProvider().installSkills(installInput());
			for (const id of LEGACY_SKILL_IDS) {
				expect(await exists(join(dir, ".codex", "skills", id))).toBe(false);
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

		it("aborts untouched when legacy is still registered after remove", async () => {
			const id = LEGACY_SKILL_IDS[0];
			await seedLegacy(id);
			const provider = makeProvider({
				respond: (args) => (args[1] === "get" ? ok() : undefined),
			});
			await expect(provider.installSkills(installInput())).rejects.toThrow(
				/Couldn't confirm the old ai-14all registration was removed from Codex/,
			);
			expect(await exists(skillPath(id))).toBe(true);
			expect(await exists(skillPath(REVIEW))).toBe(false);
			expect(calls.some((c) => c[1] === "add")).toBe(false);
			expect(calls.some((c) => c.includes("phingoo"))).toBe(false);
		});

		it("aborts when list exits non-zero (malformed config)", async () => {
			const provider = makeProvider({
				respond: (args) =>
					args[1] === "list" ? fail(1, "bad toml") : undefined,
			});
			await expect(provider.installSkills(installInput())).rejects.toThrow(
				/Couldn't confirm the old ai-14all registration/,
			);
			expect(calls.some((c) => c[1] === "add")).toBe(false);
			expect(calls.some((c) => c.includes("phingoo"))).toBe(false);
		});

		it("aborts when get rejects (ENOENT)", async () => {
			const provider = makeProvider({
				respond: (args) => {
					if (args[1] === "get") {
						return Promise.reject(new Error("spawn codex ENOENT"));
					}
					return undefined;
				},
			});
			await expect(provider.installSkills(installInput())).rejects.toThrow(
				/ENOENT/,
			);
			expect(calls.some((c) => c[1] === "add")).toBe(false);
			expect(calls.some((c) => c.includes("phingoo"))).toBe(false);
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
				"codex mcp add failed",
			);
		});

		it("throws but keeps the registration when a later skill write fails", async () => {
			// A file where the status skill dir should be makes its write fail.
			await mkdir(join(dir, ".codex", "skills"), { recursive: true });
			await writeFile(
				join(dir, ".codex", "skills", STATUS),
				"blocker",
				"utf-8",
			);
			await expect(
				makeProvider().installSkills(installInput()),
			).rejects.toThrow(/Couldn't write skills: phingoo-session-status/);
			expect(await readFile(skillPath(REVIEW), "utf-8")).toBe("review body");
			expect(calls.some((c) => c[1] === "add")).toBe(true);
			expect(
				calls.some((c) => sub(c) === "mcp remove" && c[2] === "phingoo"),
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
				["mcp", "remove", "phingoo"],
				["mcp", "get", "phingoo"],
				["mcp", "list", "--json"],
				["mcp", "remove", "ai-14all"],
				["mcp", "get", "ai-14all"],
				["mcp", "list", "--json"],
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
				/Couldn't confirm the Phingoo registration was removed from Codex/,
			);
			expect(await exists(skillPath(BUNDLED_SKILL_IDS[0]))).toBe(false);
		});

		it("throws when list fails (indeterminate)", async () => {
			const provider = makeProvider({
				respond: (args) => (args[1] === "list" ? fail(1, "boom") : undefined),
			});
			await expect(provider.uninstall(uninstallInput)).rejects.toThrow(/boom/);
		});

		it("joins errors for both registrations with '; '", async () => {
			const provider = makeProvider({
				respond: (args) => (args[1] === "get" ? ok() : undefined),
			});
			await expect(provider.uninstall(uninstallInput)).rejects.toThrow(
				/Phingoo registration.*; Couldn't confirm the old ai-14all registration/,
			);
		});

		it("without the CLI, throws when config.toml lists the legacy server; skills still removed", async () => {
			await seedLegacy(LEGACY_SKILL_IDS[0]);
			await mkdir(join(dir, ".codex"), { recursive: true });
			await writeFile(
				join(dir, ".codex", "config.toml"),
				'[mcp_servers.ai-14all]\nurl = "http://x"\n',
				"utf-8",
			);
			await expect(
				makeProvider({ cli: false }).uninstall(uninstallInput),
			).rejects.toThrow(/ai-14all/);
			expect(await exists(skillPath(LEGACY_SKILL_IDS[0]))).toBe(false);
			expect(calls).toEqual([]);
		});

		it("collects a rejecting isCliAvailable, still removes skills, and makes no CLI calls", async () => {
			await seedLegacy(BUNDLED_SKILL_IDS[0]);
			await expect(
				makeProvider({ cli: new Error("probe exploded") }).uninstall(
					uninstallInput,
				),
			).rejects.toThrow(/probe exploded/);
			expect(await exists(skillPath(BUNDLED_SKILL_IDS[0]))).toBe(false);
			expect(calls).toEqual([]);
		});

		it("without the CLI, resolves when config.toml is missing", async () => {
			await expect(
				makeProvider({ cli: false }).uninstall(uninstallInput),
			).resolves.toBeUndefined();
		});

		it("without the CLI, throws when config.toml is unparsable", async () => {
			await mkdir(join(dir, ".codex"), { recursive: true });
			await writeFile(
				join(dir, ".codex", "config.toml"),
				"= not toml [",
				"utf-8",
			);
			await expect(
				makeProvider({ cli: false }).uninstall(uninstallInput),
			).rejects.toThrow(/unreadable/);
		});
	});
});
