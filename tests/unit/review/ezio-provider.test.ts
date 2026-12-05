// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
import {
	EzioProvider,
	migrateLegacyPolicyKeys,
} from "../../../services/review/agent-skill-installer/ezio-provider.js";
import type { BundledSkill } from "../../../services/review/agent-skill-installer/skill-asset.js";

const SKILLS: BundledSkill[] = [
	{ id: "phingoo-fix-review", content: "fix body" },
	{ id: "phingoo-session-status", content: "status body" },
];
const URL = "http://127.0.0.1:51266/mcp";

type McpFile = {
	mcpServers: Record<string, { command: string; args?: string[] }>;
	toolPolicy?: Record<string, string>;
	hostPrivateTools?: string[];
};

const LEGACY = ["ai-14all-fix-review", "ai-14all-session-status"] as const;
const BUNDLED = ["phingoo-fix-review", "phingoo-session-status"] as const;
const INSTALL = {
	serverName: "phingoo",
	legacyServerName: "ai-14all",
	url: URL,
	skills: SKILLS,
	legacySkillIds: LEGACY,
};
const UNINSTALL = {
	serverName: "phingoo",
	legacyServerName: "ai-14all",
	skillIds: BUNDLED,
	legacySkillIds: LEGACY,
};
const BRIDGE = { command: "npx", args: ["-y", "mcp-remote", URL] };

async function exists(path: string): Promise<boolean> {
	return access(path).then(
		() => true,
		() => false,
	);
}

describe("migrateLegacyPolicyKeys", () => {
	it("renames legacy keys, lets an existing new key win, leaves others", () => {
		const out = migrateLegacyPolicyKeys(
			{
				toolPolicy: {
					"ai-14all__a": "deny",
					"ai-14all__b": "deny",
					phingoo__b: "allow",
					cortex__x: "allow",
				},
			},
			"ai-14all__",
			"phingoo__",
		);
		expect(out.toolPolicy).toEqual({
			phingoo__a: "deny",
			phingoo__b: "allow",
			cortex__x: "allow",
		});
	});

	it("renames and dedupes hostPrivateTools", () => {
		const out = migrateLegacyPolicyKeys(
			{ hostPrivateTools: ["ai-14all__a", "phingoo__a", "cortex__x"] },
			"ai-14all__",
			"phingoo__",
		);
		expect(out.hostPrivateTools).toEqual(["phingoo__a", "cortex__x"]);
	});

	it("leaves missing or wrong-typed fields as-is and does not mutate input", () => {
		const input = { toolPolicy: "x", hostPrivateTools: { a: 1 } };
		const out = migrateLegacyPolicyKeys(input, "ai-14all__", "phingoo__");
		expect(out).toEqual(input);
		expect(migrateLegacyPolicyKeys({}, "ai-14all__", "phingoo__")).toEqual({});
	});
});

describe("EzioProvider", () => {
	let configDir: string;
	beforeEach(async () => {
		configDir = await mkdtemp(join(tmpdir(), "ezio-cfg-"));
	});
	afterEach(async () => {
		await rm(configDir, { recursive: true, force: true });
	});

	function newProvider(
		opts: {
			cliAvailable?: boolean;
			writeConfig?: (path: string, content: string) => Promise<void>;
		} = {},
	) {
		return new EzioProvider({
			configDir,
			isCliAvailable: async () => opts.cliAvailable ?? true,
			writeConfig: opts.writeConfig,
		});
	}

	const mcpPath = () => join(configDir, "mcp.json");
	const skillFile = (id: string) => join(configDir, "skills", id, "SKILL.md");

	async function readMcp(): Promise<McpFile> {
		return JSON.parse(await readFile(mcpPath(), "utf-8"));
	}
	async function writeMcp(value: unknown): Promise<void> {
		await writeFile(mcpPath(), JSON.stringify(value), "utf-8");
	}
	async function seedLegacySkills(): Promise<void> {
		for (const id of LEGACY) {
			await mkdir(join(configDir, "skills", id), { recursive: true });
			await writeFile(skillFile(id), "old", "utf-8");
		}
	}

	it("writes every bundled skill into <configDir>/skills/<id>/SKILL.md", async () => {
		await newProvider().installSkills(INSTALL);
		expect(await readFile(skillFile("phingoo-fix-review"), "utf-8")).toBe(
			"fix body",
		);
		expect(await readFile(skillFile("phingoo-session-status"), "utf-8")).toBe(
			"status body",
		);
	});

	it("registers the stdio->HTTP mcp-remote bridge entry in mcp.json", async () => {
		await newProvider().installSkills(INSTALL);
		expect((await readMcp()).mcpServers.phingoo).toEqual(BRIDGE);
	});

	it("merges into an existing mcp.json, preserving other servers and ezio keys", async () => {
		await writeMcp({
			mcpServers: { cortex: { command: "ai-cortex", args: ["mcp"] } },
			toolPolicy: { cortex__purge_memory: "deny" },
			hostPrivateTools: ["cortex__capture_session"],
		});
		await newProvider().installSkills(INSTALL);
		const mcp = await readMcp();
		expect(mcp.mcpServers.cortex).toEqual({
			command: "ai-cortex",
			args: ["mcp"],
		});
		expect(mcp.mcpServers.phingoo).toEqual(BRIDGE);
		expect(mcp.toolPolicy).toEqual({ cortex__purge_memory: "deny" });
		expect(mcp.hostPrivateTools).toEqual(["cortex__capture_session"]);
	});

	it("is idempotent — re-install overwrites the same entry, no duplication", async () => {
		const p = newProvider();
		await p.installSkills(INSTALL);
		await p.installSkills(INSTALL);
		expect(Object.keys((await readMcp()).mcpServers)).toEqual(["phingoo"]);
	});

	it("removes the legacy server entry and adds phingoo", async () => {
		await writeMcp({
			mcpServers: { "ai-14all": BRIDGE, cortex: { command: "c" } },
		});
		await newProvider().installSkills(INSTALL);
		const mcp = await readMcp();
		expect(mcp.mcpServers["ai-14all"]).toBeUndefined();
		expect(mcp.mcpServers.phingoo).toEqual(BRIDGE);
		expect(mcp.mcpServers.cortex).toEqual({ command: "c" });
	});

	it("migrates legacy policy keys and hostPrivateTools", async () => {
		await writeMcp({
			mcpServers: {},
			toolPolicy: {
				"ai-14all__mark_review_addressed": "deny",
				cortex__x: "allow",
			},
			hostPrivateTools: ["ai-14all__a", "phingoo__a"],
		});
		await newProvider().installSkills(INSTALL);
		const mcp = await readMcp();
		expect(mcp.toolPolicy).toEqual({
			phingoo__mark_review_addressed: "deny",
			cortex__x: "allow",
		});
		expect(mcp.hostPrivateTools).toEqual(["phingoo__a"]);
	});

	it("keeps an existing phingoo policy key over the legacy one", async () => {
		await writeMcp({
			toolPolicy: {
				"ai-14all__mark_review_addressed": "deny",
				phingoo__mark_review_addressed: "allow",
			},
		});
		await newProvider().installSkills(INSTALL);
		expect((await readMcp()).toolPolicy).toEqual({
			phingoo__mark_review_addressed: "allow",
		});
	});

	it("removes legacy skills but keeps a legacy dir holding a user file", async () => {
		await seedLegacySkills();
		const userFile = join(configDir, "skills", LEGACY[0], "notes.md");
		await writeFile(userFile, "mine", "utf-8");
		await newProvider().installSkills(INSTALL);
		expect(await exists(skillFile(LEGACY[0]))).toBe(false);
		expect(await readFile(userFile, "utf-8")).toBe("mine");
		expect(await exists(join(configDir, "skills", LEGACY[1]))).toBe(false);
	});

	it("malformed mcp.json throws, creates no backup, keeps legacy skills, installs nothing", async () => {
		await writeFile(mcpPath(), "{ not json", "utf-8");
		await seedLegacySkills();
		await expect(newProvider().installSkills(INSTALL)).rejects.toThrow(
			/Couldn't confirm the old ai-14all registration was removed from ezio: /,
		);
		expect(await readFile(mcpPath(), "utf-8")).toBe("{ not json");
		expect(await exists(`${mcpPath()}.bak`)).toBe(false);
		expect(await exists(skillFile(LEGACY[0]))).toBe(true);
		expect(await exists(skillFile(LEGACY[1]))).toBe(true);
		expect(await exists(skillFile("phingoo-fix-review"))).toBe(false);
	});

	it("orders writes through the seam: legacy server, then legacy skills, then policy", async () => {
		await writeMcp({
			mcpServers: { "ai-14all": BRIDGE },
			toolPolicy: { "ai-14all__x": "deny" },
		});
		await seedLegacySkills();
		const snapshots: { legacySkill: boolean; server: boolean }[] = [];
		const real = async (path: string, content: string) => {
			await writeFile(path, content, "utf-8");
		};
		await newProvider({
			writeConfig: async (path, content) => {
				snapshots.push({
					legacySkill: await exists(skillFile(LEGACY[0])),
					server: "ai-14all" in JSON.parse(content).mcpServers,
				});
				await real(path, content);
			},
		}).installSkills(INSTALL);
		expect(snapshots).toHaveLength(3);
		// #1: legacy server already deleted from the payload, legacy skill still present.
		expect(snapshots[0]).toEqual({ legacySkill: true, server: false });
		// #2 and #3 happen after legacy skill removal.
		expect(snapshots[1].legacySkill).toBe(false);
		expect(snapshots[2].legacySkill).toBe(false);
	});

	it("policy write failure after skill cleanup leaves a recoverable partial state", async () => {
		await writeMcp({
			mcpServers: { "ai-14all": BRIDGE },
			toolPolicy: { "ai-14all__x": "deny" },
		});
		await seedLegacySkills();
		let calls = 0;
		const p = newProvider({
			writeConfig: async (path, content) => {
				calls += 1;
				if (calls === 2) throw new Error("disk full");
				await writeFile(path, content, "utf-8");
			},
		});
		await expect(p.installSkills(INSTALL)).rejects.toThrow("disk full");
		const mcp = await readMcp();
		expect(mcp.mcpServers["ai-14all"]).toBeUndefined();
		expect(mcp.mcpServers.phingoo).toBeUndefined();
		expect(mcp.toolPolicy).toEqual({ "ai-14all__x": "deny" });
		expect(await exists(skillFile(LEGACY[0]))).toBe(false);
		expect(await exists(skillFile(LEGACY[1]))).toBe(false);
		expect(await exists(skillFile("phingoo-fix-review"))).toBe(false);
	});

	it("throws when ezio CLI is unavailable and writes nothing", async () => {
		await expect(
			newProvider({ cliAvailable: false }).installSkills(INSTALL),
		).rejects.toThrow(/ezio CLI is not available/i);
		expect(await exists(mcpPath())).toBe(false);
		expect(await exists(skillFile("phingoo-fix-review"))).toBe(false);
	});

	it("uninstall removes both server keys and both skill generations, preserving others and evals", async () => {
		await writeMcp({
			mcpServers: {
				cortex: { command: "ai-cortex", args: ["mcp"] },
				"ai-14all": BRIDGE,
				phingoo: BRIDGE,
			},
		});
		await seedLegacySkills();
		const p = newProvider();
		await p.installSkills(INSTALL);
		const evalsDir = join(configDir, "skills", "phingoo-fix-review", "evals");
		await mkdir(evalsDir, { recursive: true });
		await writeFile(join(evalsDir, "evals.json"), "{}", "utf-8");
		await seedLegacySkills();
		await p.uninstall(UNINSTALL);
		const mcp = await readMcp();
		expect(mcp.mcpServers).toEqual({
			cortex: { command: "ai-cortex", args: ["mcp"] },
		});
		for (const id of [...LEGACY, ...BUNDLED]) {
			expect(await exists(skillFile(id))).toBe(false);
		}
		expect(await readFile(join(evalsDir, "evals.json"), "utf-8")).toBe("{}");
		expect(
			await exists(join(configDir, "skills", "phingoo-session-status")),
		).toBe(false);
	});

	it("uninstall with malformed mcp.json throws, removes skills, leaves the file untouched", async () => {
		await writeFile(mcpPath(), "{ not json", "utf-8");
		await seedLegacySkills();
		await expect(newProvider().uninstall(UNINSTALL)).rejects.toThrow(
			/Couldn't confirm the registrations were removed from ezio: mcp\.json is unreadable: /,
		);
		expect(await readFile(mcpPath(), "utf-8")).toBe("{ not json");
		expect(await exists(skillFile(LEGACY[0]))).toBe(false);
	});

	it("uninstall throws when the config write fails", async () => {
		await writeMcp({ mcpServers: { phingoo: BRIDGE } });
		const p = newProvider({
			writeConfig: async () => {
				throw new Error("read-only");
			},
		});
		await expect(p.uninstall(UNINSTALL)).rejects.toThrow("read-only");
	});

	it.each([[JSON.stringify("x")], [JSON.stringify(["a"])]])(
		"install fails closed when mcpServers is not an object (%s)",
		async (value) => {
			const raw = `{"mcpServers":${value}}`;
			await writeFile(mcpPath(), raw, "utf-8");
			await expect(newProvider().installSkills(INSTALL)).rejects.toThrow(
				/Couldn't confirm the old ai-14all registration was removed from ezio: /,
			);
			expect(await readFile(mcpPath(), "utf-8")).toBe(raw);
			expect(await exists(skillFile("phingoo-fix-review"))).toBe(false);
		},
	);

	it("uninstall leaves the file untouched when mcpServers is not an object", async () => {
		const raw = '{"mcpServers":"x"}';
		await writeFile(mcpPath(), raw, "utf-8");
		await expect(newProvider().uninstall(UNINSTALL)).rejects.toThrow(
			/mcp\.json is unreadable: mcpServers is not an object/,
		);
		expect(await readFile(mcpPath(), "utf-8")).toBe(raw);
	});

	it("wraps a write #1 failure in the legacy-registration message", async () => {
		await writeMcp({ mcpServers: { "ai-14all": BRIDGE } });
		const p = newProvider({
			writeConfig: async () => {
				throw new Error("disk full");
			},
		});
		await expect(p.installSkills(INSTALL)).rejects.toThrow(
			"Couldn't confirm the old ai-14all registration was removed from ezio: disk full",
		);
	});

	it("uninstall resolves when there is no mcp.json or skills", async () => {
		await expect(newProvider().uninstall(UNINSTALL)).resolves.toBeUndefined();
	});
});
