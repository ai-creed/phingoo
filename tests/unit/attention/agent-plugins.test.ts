// @vitest-environment node
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { generatedPluginFiles } from "../../../scripts/generate-agent-plugins";
import { HOOK_NORMALIZERS } from "../../../services/attention/hook-normalizer-registry";
import { normalizeHook } from "../../../services/attention/hook-normalizers";
import { parseSpoolLine } from "../../../services/attention/spool";

const ROOT = join(__dirname, "../../../agent-plugins");
const json = (...p: string[]) =>
	JSON.parse(readFileSync(join(ROOT, ...p), "utf8"));

describe("agent-plugins bundles", () => {
	it("checked-in hook files are exactly what the installer's command builder generates", () => {
		for (const [rel, text] of Object.entries(generatedPluginFiles())) {
			expect(readFileSync(join(ROOT, rel), "utf8"), rel).toBe(text);
		}
	});

	it("manifests carry a name, a version and the link back to the app", () => {
		const claude = json("claude-code", ".claude-plugin", "plugin.json");
		expect(claude).toMatchObject({
			name: "phingoo-attention",
			homepage: "https://ai-creed.dev/projects/phingoo/",
		});
		expect(claude.version).toMatch(/^\d+\.\d+\.\d+$/);
		expect(json(".claude-plugin", "marketplace.json").plugins[0]).toMatchObject(
			{ name: "phingoo-attention", source: "./claude-code" },
		);
		expect(
			json(".agents", "plugins", "marketplace.json").plugins[0].source,
		).toBe("./codex");
		expect(
			json("codex", ".codex-plugin", "plugin.json").interface.websiteUrl,
		).toBe("https://ai-creed.dev/projects/phingoo/");
		expect(json("gemini-cli", "gemini-extension.json")).toMatchObject({
			name: "phingoo-attention",
		});
		expect(json("opencode", "package.json")).toMatchObject({
			homepage: "https://ai-creed.dev/projects/phingoo/",
			main: "phingoo-attention.js",
		});
	});

	it("no bundle has dependencies, install scripts or a network call", () => {
		const pkg = json("opencode", "package.json");
		expect(pkg.dependencies).toBeUndefined();
		expect(pkg.scripts).toBeUndefined();
		const walk = (dir: string): string[] =>
			readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
				e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
			);
		const files = walk(ROOT);
		expect(files.length).toBeLessThan(20);
		for (const f of files.filter((f) => !f.endsWith(".md"))) {
			const text = readFileSync(f, "utf8");
			expect(text, f).not.toMatch(
				/\bcurl\b|\bwget\b|fetch\(|https?:\/\/(?!ai-creed\.dev)|\bnc\b|node:http|node:net/,
			);
		}
	});

	it("every bundle's README says what it does, that nothing leaves the machine, how to remove it, and flags the licence", () => {
		for (const dir of ["claude-code", "codex", "gemini-cli", "opencode"]) {
			const readme = readFileSync(join(ROOT, dir, "README.md"), "utf8");
			expect(readme, dir).toMatch(/## What it does/);
			expect(readme, dir).toMatch(/Nothing is sent off your machine/);
			expect(readme, dir).toMatch(/## Remove/);
			expect(readme, dir).toMatch(/LICENSE\s+placeholder/);
			expect(readme, dir).toContain("https://ai-creed.dev/projects/phingoo/");
			expect(existsSync(join(ROOT, dir, "LICENSE")), dir).toBe(false);
		}
	});

	it("the opencode plugin spools state fields only, and never throws", async () => {
		const dir = mkdtempSync(join(tmpdir(), "phingoo-oc-"));
		const saved = {
			a: process.env.PHINGOO_ATTENTION_DIR,
			t: process.env.PHINGOO_TERMINAL_SESSION_ID,
		};
		process.env.PHINGOO_ATTENTION_DIR = dir;
		process.env.PHINGOO_TERMINAL_SESSION_ID = "term-3";
		try {
			const url = pathToFileURL(join(ROOT, "opencode", "phingoo-attention.js"));
			const mod = await import(url.href);
			const hooks = await mod.PhingooAttention({ directory: "/work/repo" });
			await hooks.event({
				event: {
					type: "permission.asked",
					properties: {
						id: "p1",
						sessionID: "ses_1",
						permission: "bash",
						patterns: ["rm -rf *"],
						metadata: { secret: "do-not-spool" },
					},
				},
			});
			await hooks.event({
				event: {
					type: "message.part.updated",
					properties: { sessionID: "ses_1", part: { text: "model output" } },
				},
			});
			await hooks.event({
				event: {
					type: "session.error",
					properties: {
						sessionID: "ses_1",
						error: {
							name: "ApiError",
							data: { message: "boom", responseBody: "do-not-spool" },
						},
					},
				},
			});
			await hooks.event({ event: null });
			await hooks.event({});
			const text = readFileSync(join(dir, "spool", "opencode.jsonl"), "utf8");
			expect(text).not.toContain("do-not-spool");
			expect(text).not.toContain("model output");
			const events = text
				.split("\n")
				.map(parseSpoolLine)
				.filter((e) => e !== null);
			expect(events.map((e) => e.event)).toEqual([
				"permission.asked",
				"session.error",
			]);
			expect(events[0]).toMatchObject({
				cli: "opencode",
				terminalSessionId: "term-3",
				sessionId: "ses_1",
				cwd: "/work/repo",
			});
			expect(
				events.map(
					(e) =>
						normalizeHook("opencode", e.payload, e.ts, HOOK_NORMALIZERS)?.kind,
				),
			).toEqual(["needs-input", "error"]);
		} finally {
			if (saved.a === undefined) delete process.env.PHINGOO_ATTENTION_DIR;
			else process.env.PHINGOO_ATTENTION_DIR = saved.a;
			if (saved.t === undefined) delete process.env.PHINGOO_TERMINAL_SESSION_ID;
			else process.env.PHINGOO_TERMINAL_SESSION_ID = saved.t;
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("what a real opencode run spooled through the plugin maps to working then done", () => {
		const kinds = readFileSync(
			join(
				__dirname,
				"../../fixtures/attention/hooks/opencode-plugin-scripted-session.spool.jsonl",
			),
			"utf8",
		)
			.split("\n")
			.map(parseSpoolLine)
			.filter((e) => e !== null)
			.map(
				(e) =>
					normalizeHook("opencode", e.payload, e.ts, HOOK_NORMALIZERS)?.kind,
			);
		expect(kinds[0]).toBe("session-start");
		expect(kinds[1]).toBe("turn-start");
		expect(kinds.at(-1)).toBe("turn-end");
		expect(kinds).not.toContain("needs-input");
	});
});
