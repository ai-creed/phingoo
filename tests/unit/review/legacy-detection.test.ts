// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	detectLegacyInstalled,
	type RegistrationSource,
} from "../../../services/review/agent-skill-installer/legacy-detection.js";

const LEGACY_IDS = ["ai-14all-fix-review", "ai-14all-session-status"];

describe("detectLegacyInstalled", () => {
	let dir: string;
	let skillsDir: string;
	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), "legacy-det-"));
		skillsDir = join(dir, "skills");
		// A current install is always present alongside the remnant.
		await mkdir(join(skillsDir, "phingoo-fix-review"), { recursive: true });
		await writeFile(
			join(skillsDir, "phingoo-fix-review", "SKILL.md"),
			"x",
			"utf-8",
		);
	});
	afterEach(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	async function config(
		kind: RegistrationSource["kind"],
		text: string | null,
	): Promise<RegistrationSource> {
		const path = join(dir, kind === "codex-toml" ? "config.toml" : "cfg.json");
		if (text !== null) await writeFile(path, text, "utf-8");
		return { kind, path };
	}

	async function detect(
		registration: RegistrationSource,
		legacyPolicyPrefix?: string,
	) {
		return detectLegacyInstalled({
			skillsDir,
			legacySkillIds: LEGACY_IDS,
			legacyServerName: "ai-14all",
			registration,
			legacyPolicyPrefix,
		});
	}

	async function seedSkill(id: string) {
		await mkdir(join(skillsDir, id), { recursive: true });
		await writeFile(join(skillsDir, id, "SKILL.md"), "x", "utf-8");
	}

	it("detects a legacy review skill", async () => {
		await seedSkill("ai-14all-fix-review");
		expect(await detect(await config("claude-json", "{}"))).toBe(true);
	});

	it("detects a legacy session-status skill", async () => {
		await seedSkill("ai-14all-session-status");
		expect(await detect(await config("claude-json", "{}"))).toBe(true);
	});

	it("detects a Claude JSON registration", async () => {
		const reg = await config(
			"claude-json",
			JSON.stringify({ mcpServers: { "ai-14all": {} } }),
		);
		expect(await detect(reg)).toBe(true);
	});

	it("detects a Codex TOML registration", async () => {
		const reg = await config(
			"codex-toml",
			'[mcp_servers.ai-14all]\nurl = "x"\n',
		);
		expect(await detect(reg)).toBe(true);
	});

	it("detects an ezio mcpServers registration", async () => {
		const reg = await config(
			"ezio-mcp-json",
			JSON.stringify({ mcpServers: { "ai-14all": {} } }),
		);
		expect(await detect(reg, "ai-14all__")).toBe(true);
	});

	it("detects an ezio toolPolicy key", async () => {
		const reg = await config(
			"ezio-mcp-json",
			JSON.stringify({ toolPolicy: { "ai-14all__x": "deny" } }),
		);
		expect(await detect(reg, "ai-14all__")).toBe(true);
	});

	it("detects an ezio hostPrivateTools entry", async () => {
		const reg = await config(
			"ezio-mcp-json",
			JSON.stringify({ hostPrivateTools: ["ai-14all__x"] }),
		);
		expect(await detect(reg, "ai-14all__")).toBe(true);
	});

	it("returns false for a missing config file", async () => {
		expect(await detect(await config("claude-json", null))).toBe(false);
		expect(
			await detect(await config("ezio-mcp-json", null), "ai-14all__"),
		).toBe(false);
	});

	it("returns false for configs without registrations", async () => {
		expect(await detect(await config("claude-json", "{}"))).toBe(false);
		expect(await detect(await config("codex-toml", 'model = "x"\n'))).toBe(
			false,
		);
		const ezio = await config(
			"ezio-mcp-json",
			JSON.stringify({ hostPrivateTools: "x" }),
		);
		expect(await detect(ezio, "ai-14all__")).toBe(false);
	});

	it("treats unparsable JSON or TOML as legacy present", async () => {
		expect(await detect(await config("claude-json", "{ nope"))).toBe(true);
		expect(await detect(await config("codex-toml", "= = ="))).toBe(true);
	});

	it("ignores a leftover legacy dir holding only evals/", async () => {
		const evals = join(skillsDir, "ai-14all-fix-review", "evals");
		await mkdir(evals, { recursive: true });
		await writeFile(join(evals, "evals.json"), "{}", "utf-8");
		expect(await detect(await config("claude-json", "{}"))).toBe(false);
	});

	it.skipIf(process.getuid?.() === 0)(
		"treats an unreadable legacy skill dir as legacy present",
		async () => {
			await seedSkill("ai-14all-fix-review");
			const legacyDir = join(skillsDir, "ai-14all-fix-review");
			await chmod(legacyDir, 0o000);
			try {
				expect(await detect(await config("claude-json", "{}"))).toBe(true);
			} finally {
				await chmod(legacyDir, 0o755);
			}
		},
	);

	it("ignores legacyPolicyPrefix for non-ezio sources", async () => {
		const reg = await config("codex-toml", 'model = "x"\n');
		expect(await detect(reg, "ai-14all__")).toBe(false);
	});
});
