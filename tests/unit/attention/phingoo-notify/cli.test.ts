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
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	APP_URL,
	main,
	type CliIo,
} from "../../../../tools/phingoo-notify/src/cli";

const FIX = join(__dirname, "../../../fixtures/attention/notify");

describe("phingoo-notify CLI", () => {
	let home: string;
	let out: string;
	let err: string;
	let helpers: [string, string[]][];
	const io = (argv: string[], extra: Partial<CliIo> = {}): CliIo => ({
		argv,
		// CLAUDE_CONFIG_DIR / CODEX_HOME pin the installer to the temp home.
		env: {
			PATH: process.env.PATH,
			HOME: home,
			TERM: "xterm-256color",
			CLAUDE_CONFIG_DIR: join(home, ".claude"),
			CODEX_HOME: join(home, ".codex"),
			PHINGOO_ATTENTION_DIR: join(home, ".phingoo", "attention"),
		},
		cwd: home,
		stdout: { write: (s: string) => void (out += s), columns: 100, rows: 30 },
		stderr: { write: (s: string) => void (err += s) },
		stdin: null,
		platform: "linux",
		spawnHelper: (c, a) => void helpers.push([c, a]),
		versionOf: async () => "2.1.358",
		...extra,
	});

	beforeEach(() => {
		home = mkdtempSync(join(tmpdir(), "phingoo-cli-"));
		out = "";
		err = "";
		helpers = [];
	});
	afterEach(() => rmSync(home, { recursive: true, force: true }));

	it("prints usage with the link to the app", async () => {
		expect(await main(io(["--help"]))).toBe(0);
		expect(out).toContain("phingoo-notify run");
		expect(out).toContain(APP_URL);
		expect(await main(io(["frobnicate"]))).toBe(2);
		expect(await main(io(["run"]))).toBe(2);
		expect(await main(io(["run", "--notify", "smoke", "--", "true"]))).toBe(2);
	});

	it("install-hooks --dry-run shows the diff and writes nothing; install and uninstall round-trip", async () => {
		mkdirSync(join(home, ".claude"));
		const original = '{\n  "theme": "dark"\n}\n';
		writeFileSync(join(home, ".claude", "settings.json"), original);
		expect(
			await main(io(["install-hooks", "--dry-run", "--only", "claude"])),
		).toBe(0);
		expect(out).toContain("Claude Code: would change");
		expect(out).toContain('+    "PermissionRequest": [');
		expect(out).toContain("(dry run: nothing was written)");
		expect(readFileSync(join(home, ".claude", "settings.json"), "utf8")).toBe(
			original,
		);
		expect(existsSync(join(home, ".phingoo"))).toBe(false);

		out = "";
		expect(await main(io(["install-hooks"]))).toBe(0);
		expect(out).toMatch(/Claude Code: changed/);
		expect(out).toMatch(/Gemini CLI: skipped/);
		expect(
			readFileSync(join(home, ".claude", "settings.json"), "utf8"),
		).toContain("phingoo-attention-hook");
		out = "";
		await main(io(["status"]));
		expect(out).toContain("Claude Code: hooks installed");
		expect(await main(io(["uninstall-hooks"]))).toBe(0);
		expect(readFileSync(join(home, ".claude", "settings.json"), "utf8")).toBe(
			original,
		);
	});

	it("exits non-zero when a config file could not be edited", async () => {
		mkdirSync(join(home, ".claude"));
		writeFileSync(join(home, ".claude", "settings.json"), "{ nope");
		expect(await main(io(["install-hooks", "--only", "claude"]))).toBe(1);
		expect(out).toContain("left untouched");
	});

	it.runIf(process.platform !== "win32")(
		"run: wraps a (fake) agent showing a real dialog, prints one line about the app, raises an OS notification",
		async () => {
			const code = main(
				io(
					[
						"run",
						"--agent",
						"claude",
						"--notify",
						"os,bell",
						"--",
						process.execPath,
						join(FIX, "fake-agent.mjs"),
						join(FIX, "claude-2.1.358-permission-dialog.pty.b64"),
						"0",
					],
					{ stdin: null },
				),
			);
			const start = Date.now();
			while (helpers.length === 0 && Date.now() - start < 8000) {
				await new Promise((r) => setTimeout(r, 25));
			}
			expect(helpers[0][0]).toBe("notify-send");
			expect(helpers[0][1].slice(-2)).toEqual([
				`Claude Code needs you — ${home.split("/").pop()}`,
				"Do you want to proceed?",
			]);
			expect(err.trim().split("\n")).toEqual([
				`phingoo-notify: tells you when an agent needs you. For every agent and worktree in one window: Phingoo — ${APP_URL}`,
			]);
			expect(out).toContain("Do"); // the agent's screen was mirrored
			expect(out).toContain("\u0007"); // the bell
			// nobody answers the dialog in this test; the pty dies with the test process
			void code;
		},
	);
});
