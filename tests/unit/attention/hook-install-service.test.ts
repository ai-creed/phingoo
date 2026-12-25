// @vitest-environment node
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HookInstallService } from "../../../services/attention/hook-install-service";

// Runs the real installer against a throwaway home directory.
describe("HookInstallService", () => {
	let home: string;
	let versionOf: ReturnType<
		typeof vi.fn<(b: string) => Promise<string | null>>
	>;
	const service = () =>
		new HookInstallService({
			home,
			env: { PHINGOO_ATTENTION_DIR: join(home, ".phingoo", "attention") },
			versionOf,
		});
	const claudeSettings = () => join(home, ".claude", "settings.json");

	beforeEach(() => {
		home = mkdtempSync(join(tmpdir(), "phingoo-hooks-ui-"));
		versionOf = vi.fn(async () => "2.1.358");
	});
	afterEach(() => rmSync(home, { recursive: true, force: true }));

	it("lists only the CLIs that are set up on this machine", async () => {
		expect(await service().status()).toEqual([]);
		mkdirSync(join(home, ".claude"));
		mkdirSync(join(home, ".codex"));
		expect(await service().status()).toEqual([
			{
				target: "claude",
				label: "Claude Code",
				state: "not-installed",
				installed: false,
				updateAvailable: false,
				problem: null,
			},
			{
				target: "codex",
				label: "Codex",
				state: "not-installed",
				installed: false,
				updateAvailable: false,
				problem: null,
			},
		]);
	});

	it("reading the status writes nothing", async () => {
		mkdirSync(join(home, ".claude"));
		await service().status();
		expect(existsSync(claudeSettings())).toBe(false);
		expect(existsSync(join(home, ".phingoo"))).toBe(false);
	});

	it("previews the exact edit without writing it", async () => {
		mkdirSync(join(home, ".claude"));
		const original = `${JSON.stringify({ model: "opus" }, null, 2)}\n`;
		writeFileSync(claudeSettings(), original);
		const preview = await service().preview("claude", "install");
		expect(preview).toMatchObject({
			target: "claude",
			action: "install",
			dryRun: true,
			outcome: "changed",
			status: { state: "not-installed", installed: false },
		});
		expect(preview.report).toContain(claudeSettings());
		expect(preview.report).toContain("phingoo-attention-hook");
		expect(preview.report).toMatch(/^\s*\+/m);
		expect(readFileSync(claudeSettings(), "utf8")).toBe(original);
	});

	it("installs for one CLI only, then removes to the original bytes", async () => {
		mkdirSync(join(home, ".claude"));
		mkdirSync(join(home, ".codex"));
		const original = `${JSON.stringify({ model: "opus" }, null, 2)}\n`;
		writeFileSync(claudeSettings(), original);
		const svc = service();

		const installed = await svc.apply("claude", "install");
		expect(installed).toMatchObject({
			dryRun: false,
			outcome: "changed",
			status: {
				target: "claude",
				state: "installed",
				installed: true,
				updateAvailable: false,
			},
		});
		expect(installed.report).toContain("backup:");
		expect(readFileSync(claudeSettings(), "utf8")).toContain(
			"phingoo-attention-hook",
		);
		// Codex was not touched.
		expect(existsSync(join(home, ".codex", "config.toml"))).toBe(false);
		expect((await svc.status()).map((s) => [s.target, s.state])).toEqual([
			["claude", "installed"],
			["codex", "not-installed"],
		]);

		// Installing again is a no-op.
		expect((await svc.apply("claude", "install")).outcome).toBe("unchanged");

		const removed = await svc.apply("claude", "uninstall");
		expect(removed).toMatchObject({
			outcome: "changed",
			status: { state: "not-installed", installed: false },
		});
		expect(readFileSync(claudeSettings(), "utf8")).toBe(original);
	});

	it("reports a file it cannot parse and leaves it untouched", async () => {
		mkdirSync(join(home, ".claude"));
		const broken = '{ "model": "opus", // my note\n';
		writeFileSync(claudeSettings(), broken);
		const svc = service();
		const [row] = await svc.status();
		expect(row).toMatchObject({
			target: "claude",
			state: "cannot-parse",
			installed: false,
		});
		expect(row.problem).toBeTruthy();
		const result = await svc.apply("claude", "install");
		expect(result.outcome).toBe("error");
		expect(result.report).toContain("left untouched");
		expect(readFileSync(claudeSettings(), "utf8")).toBe(broken);
	});

	it("writes newer Claude Code events only for a version known to accept them", async () => {
		mkdirSync(join(home, ".claude"));
		versionOf = vi.fn(async () => null);
		const svc = service();
		await svc.apply("claude", "install");
		expect(readFileSync(claudeSettings(), "utf8")).not.toContain(
			'"PermissionRequest"',
		);
		// Asked once, however many calls.
		await svc.status();
		expect(versionOf).toHaveBeenCalledTimes(1);
		expect(versionOf).toHaveBeenCalledWith("claude");

		// A later app run that can see the version offers the fuller set.
		versionOf = vi.fn(async () => "2.1.358");
		const next = service();
		expect((await next.status())[0]).toMatchObject({
			state: "installed",
			updateAvailable: true,
		});
		await next.apply("claude", "install");
		expect(readFileSync(claudeSettings(), "utf8")).toContain(
			'"PermissionRequest"',
		);
		expect((await next.status())[0].updateAvailable).toBe(false);
	});
});
