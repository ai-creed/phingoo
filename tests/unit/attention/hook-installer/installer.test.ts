// @vitest-environment node
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as parseToml } from "smol-toml";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	formatHookReport,
	hookStatus,
	installHooks,
	uninstallHooks,
	type HookInstallOptions,
} from "../../../../services/attention/hook-installer";
import { claudeEvents } from "../../../../services/attention/hook-installer/targets";

describe("hook installer (on a temp home)", () => {
	let home: string;
	let clock: number;
	const opts = (
		extra: Partial<HookInstallOptions> = {},
	): HookInstallOptions => ({
		home,
		env: {},
		now: () => clock,
		versions: { claude: "2.1.358" },
		...extra,
	});
	const p = (...parts: string[]) => join(home, ...parts);
	const read = (...parts: string[]) => readFileSync(p(...parts), "utf8");
	const backups = () => {
		const dir = p(".phingoo", "attention", "hook-installer", "backups");
		return existsSync(dir) ? readdirSync(dir) : [];
	};

	const CLAUDE_SETTINGS = `{
  "theme": "dark",
  "hooks": {
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "afplay /System/Library/Sounds/Glass.aiff"
          }
        ]
      }
    ]
  },
  "permissions": { "allow": ["Read", "Bash(git status)"] }
}
`;
	const CODEX_CONFIG = `model = "gpt-5.5"
notify = ["terminal-notifier", "-title", "Codex"]

[tui]
notifications = true
`;

	beforeEach(() => {
		home = mkdtempSync(join(tmpdir(), "phingoo-inst-"));
		clock = Date.parse("2026-12-25T12:00:00Z");
	});
	afterEach(() => rmSync(home, { recursive: true, force: true }));

	it("skips CLIs that are not set up, and creates nothing", () => {
		const report = installHooks(opts());
		expect(report.targets.map((t) => t.status)).toEqual([
			"skipped",
			"skipped",
			"skipped",
			"skipped",
		]);
		expect(readdirSync(home)).toEqual([]);
	});

	it("installs into existing Claude settings, keeping the user's hooks and keys", () => {
		mkdirSync(p(".claude"));
		writeFileSync(p(".claude", "settings.json"), CLAUDE_SETTINGS);
		const report = installHooks(opts({ targets: ["claude"] }));
		expect(report.targets[0].status).toBe("changed");
		const s = JSON.parse(read(".claude", "settings.json"));
		expect(s.theme).toBe("dark");
		expect(s.permissions).toEqual({ allow: ["Read", "Bash(git status)"] });
		expect(s.hooks.Stop[0].hooks[0].command).toBe(
			"afplay /System/Library/Sounds/Glass.aiff",
		);
		expect(Object.keys(s.hooks).sort()).toEqual(
			[...claudeEvents("2.1.358")].sort(),
		);
		for (const event of claudeEvents("2.1.358")) {
			const ours = s.hooks[event]
				.flatMap((g: { hooks: { command: string }[] }) => g.hooks)
				.filter((h: { command: string }) =>
					h.command.includes("phingoo-attention-hook"),
				);
			expect(ours).toHaveLength(1);
			expect(ours[0].command).toContain(`\\"event\\":\\"${event}\\"`);
		}
		// one timestamped backup with the original bytes
		expect(report.targets[0].backups).toHaveLength(1);
		expect(report.targets[0].backups[0]).toMatch(
			/20261225T120000Z-.*settings\.json$/,
		);
		expect(readFileSync(report.targets[0].backups[0], "utf8")).toBe(
			CLAUDE_SETTINGS,
		);
		expect(hookStatus(opts({ targets: ["claude"] }))[0]).toMatchObject({
			present: true,
			installed: true,
		});
	});

	it("double install = no change, no second backup", () => {
		mkdirSync(p(".claude"));
		writeFileSync(p(".claude", "settings.json"), CLAUDE_SETTINGS);
		installHooks(opts({ targets: ["claude"] }));
		const first = read(".claude", "settings.json");
		clock += 60_000;
		const again = installHooks(opts({ targets: ["claude"] }));
		expect(again.targets[0].status).toBe("unchanged");
		expect(again.targets[0].files[0].changed).toBe(false);
		expect(read(".claude", "settings.json")).toBe(first);
		expect(backups()).toHaveLength(1);
	});

	it("uninstall restores byte-identical content when nothing else changed", () => {
		mkdirSync(p(".claude"));
		// deliberately odd formatting a re-serializer could never reproduce
		const odd = '{"theme":"dark",\n\n      "hooks":{ "Stop":[] },"x":[1,\n2]}';
		writeFileSync(p(".claude", "settings.json"), odd);
		installHooks(opts({ targets: ["claude"] }));
		expect(read(".claude", "settings.json")).not.toBe(odd);
		const report = uninstallHooks(opts({ targets: ["claude"] }));
		expect(report.targets[0].status).toBe("changed");
		expect(read(".claude", "settings.json")).toBe(odd);
		expect(hookStatus(opts({ targets: ["claude"] }))[0].installed).toBe(false);
		// and a second uninstall is a no-op
		expect(
			uninstallHooks(opts({ targets: ["claude"] })).targets[0].status,
		).toBe("unchanged");
	});

	it("uninstall removes a file the installer created (and leaves the directory)", () => {
		mkdirSync(p(".claude"));
		installHooks(opts({ targets: ["claude"] }));
		expect(existsSync(p(".claude", "settings.json"))).toBe(true);
		uninstallHooks(opts({ targets: ["claude"] }));
		expect(existsSync(p(".claude", "settings.json"))).toBe(false);
		expect(existsSync(p(".claude"))).toBe(true);
	});

	it("uninstall after the user edited the file removes exactly our entries and keeps their edit", () => {
		mkdirSync(p(".claude"));
		writeFileSync(p(".claude", "settings.json"), CLAUDE_SETTINGS);
		installHooks(opts({ targets: ["claude"] }));
		const edited = JSON.parse(read(".claude", "settings.json"));
		edited.model = "opus";
		edited.hooks.PreToolUse.push({
			matcher: "Bash",
			hooks: [{ type: "command", command: "./guard.sh" }],
		});
		writeFileSync(
			p(".claude", "settings.json"),
			JSON.stringify(edited, null, 2),
		);
		uninstallHooks(opts({ targets: ["claude"] }));
		const s = JSON.parse(read(".claude", "settings.json"));
		expect(s).toEqual({
			...JSON.parse(CLAUDE_SETTINGS),
			model: "opus",
			hooks: {
				Stop: JSON.parse(CLAUDE_SETTINGS).hooks.Stop,
				PreToolUse: [
					{
						matcher: "Bash",
						hooks: [{ type: "command", command: "./guard.sh" }],
					},
				],
			},
		});
		expect(read(".claude", "settings.json")).not.toContain("phingoo");
	});

	it("re-install after a user edit must not later 'restore' over that edit", () => {
		mkdirSync(p(".claude"));
		writeFileSync(p(".claude", "settings.json"), CLAUDE_SETTINGS);
		installHooks(opts({ targets: ["claude"], versions: { claude: null } }));
		const edited = JSON.parse(read(".claude", "settings.json"));
		edited.model = "opus";
		writeFileSync(
			p(".claude", "settings.json"),
			JSON.stringify(edited, null, 2),
		);
		// upgrade (a newer Claude adds events) on top of the edited file
		expect(installHooks(opts({ targets: ["claude"] })).targets[0].status).toBe(
			"changed",
		);
		uninstallHooks(opts({ targets: ["claude"] }));
		expect(JSON.parse(read(".claude", "settings.json")).model).toBe("opus");
	});

	it("a malformed file is reported and left untouched; other files still install", () => {
		mkdirSync(p(".claude"));
		mkdirSync(p(".codex"));
		const broken = '{ "hooks": { "Stop": [ }  // oops';
		writeFileSync(p(".claude", "settings.json"), broken);
		writeFileSync(p(".codex", "config.toml"), "model = \n[[[");
		const report = installHooks(opts({ targets: ["claude", "codex"] }));
		expect(report.targets[0].status).toBe("error");
		expect(report.targets[0].files[0].error).toMatch(/not valid JSON/);
		expect(report.targets[0].notes.join(" ")).toContain("left untouched");
		expect(read(".claude", "settings.json")).toBe(broken);
		expect(report.targets[1].status).toBe("error");
		expect(read(".codex", "config.toml")).toBe("model = \n[[[");
		// the Codex hooks.json next to the broken config.toml is independent
		expect(
			report.targets[1].files.map((f) => [
				f.path.endsWith("hooks.json"),
				f.changed,
			]),
		).toEqual([
			[false, false],
			[true, true],
		]);
		expect(backups()).toHaveLength(0);
	});

	it("Codex: a notify the user already set is chained, not replaced, and comes back on uninstall", () => {
		mkdirSync(p(".codex"));
		writeFileSync(p(".codex", "config.toml"), CODEX_CONFIG);
		installHooks(opts({ targets: ["codex"] }));
		const cfg = parseToml(read(".codex", "config.toml")) as {
			notify: string[];
			model: string;
			tui: unknown;
		};
		expect(cfg.notify.slice(0, 2)).toEqual(["sh", "-c"]);
		expect(cfg.notify.slice(-3)).toEqual([
			"terminal-notifier",
			"-title",
			"Codex",
		]);
		expect(cfg.model).toBe("gpt-5.5");
		expect(cfg.tui).toEqual({ notifications: true });
		const hooks = JSON.parse(read(".codex", "hooks.json"));
		expect(Object.keys(hooks.hooks)).toContain("PermissionRequest");
		uninstallHooks(opts({ targets: ["codex"] }));
		expect(read(".codex", "config.toml")).toBe(CODEX_CONFIG);
		expect(existsSync(p(".codex", "hooks.json"))).toBe(false);
	});

	it("honours CODEX_HOME and CLAUDE_CONFIG_DIR", () => {
		mkdirSync(p("alt-codex"));
		mkdirSync(p("alt-claude"));
		installHooks(
			opts({
				env: { CODEX_HOME: p("alt-codex"), CLAUDE_CONFIG_DIR: p("alt-claude") },
				targets: ["codex", "claude"],
			}),
		);
		expect(existsSync(p("alt-codex", "config.toml"))).toBe(true);
		expect(existsSync(p("alt-claude", "settings.json"))).toBe(true);
		expect(existsSync(p(".codex"))).toBe(false);
	});

	it("Gemini CLI and Qwen Code: their own event names, timeout units and reply", () => {
		mkdirSync(p(".gemini"));
		mkdirSync(p(".qwen"));
		writeFileSync(
			p(".gemini", "settings.json"),
			'{\n\t"general": { "vimMode": true }\n}\n',
		);
		installHooks(opts({ targets: ["gemini", "qwen"] }));
		const g = JSON.parse(read(".gemini", "settings.json"));
		expect(g.general).toEqual({ vimMode: true });
		expect(Object.keys(g.hooks)).toEqual([
			"SessionStart",
			"BeforeAgent",
			"BeforeTool",
			"AfterTool",
			"Notification",
			"AfterAgent",
			"SessionEnd",
		]);
		expect(g.hooks.AfterAgent[0].hooks[0]).toMatchObject({
			type: "command",
			name: "phingoo-attention",
			timeout: 5000,
		});
		expect(g.hooks.AfterAgent[0].hooks[0].command).toMatch(
			/echo "\{\}"' phingoo-attention-hook-v1$/,
		);
		expect(read(".gemini", "settings.json")).toContain('\n\t"general"'); // tab indent kept
		const q = JSON.parse(read(".qwen", "settings.json"));
		expect(q.hooks.PermissionRequest[0].hooks[0].timeout).toBe(5);
		uninstallHooks(opts({ targets: ["gemini", "qwen"] }));
		expect(read(".gemini", "settings.json")).toBe(
			'{\n\t"general": { "vimMode": true }\n}\n',
		);
		expect(existsSync(p(".qwen", "settings.json"))).toBe(false);
	});

	it("only writes event names the installed Claude Code version accepts", () => {
		mkdirSync(p(".claude"));
		const report = installHooks(
			opts({ targets: ["claude"], versions: { claude: null } }),
		);
		const s = JSON.parse(read(".claude", "settings.json"));
		expect(Object.keys(s.hooks)).not.toContain("PermissionRequest");
		expect(Object.keys(s.hooks)).not.toContain("StopFailure");
		expect(Object.keys(s.hooks)).toContain("Notification");
		expect(report.targets[0].notes.join(" ")).toMatch(
			/PermissionRequest is not installed/,
		);
		expect(claudeEvents("2.0.76")).not.toContain("PermissionRequest");
		expect(claudeEvents("2.1.100")).toContain("PermissionRequest");
		expect(claudeEvents("2.1.100")).not.toContain("StopFailure");
	});

	it("dry-run returns the diff and writes nothing at all", () => {
		mkdirSync(p(".claude"));
		writeFileSync(p(".claude", "settings.json"), CLAUDE_SETTINGS);
		const report = installHooks(opts({ targets: ["claude"], dryRun: true }));
		expect(report.dryRun).toBe(true);
		expect(report.targets[0].status).toBe("changed");
		const file = report.targets[0].files[0];
		expect(file.changed).toBe(true);
		expect(file.diff).toContain('+    "Notification": [');
		expect(file.diff).not.toContain('-  "theme"');
		// KNOWN LIMIT, shown honestly in the diff: the file is re-serialized
		// with its own indent, so a hand-inlined object is expanded. Nothing
		// else is removed, and uninstall restores the original bytes.
		expect(file.diff.split("\n").filter((l) => l.startsWith("-"))).toEqual([
			'-  "permissions": { "allow": ["Read", "Bash(git status)"] }',
		]);
		expect(read(".claude", "settings.json")).toBe(CLAUDE_SETTINGS);
		expect(existsSync(p(".phingoo"))).toBe(false);
		expect(formatHookReport(report)).toMatch(
			/Claude Code: would change\n {2}edit .*settings\.json/,
		);
		// uninstall dry-run on an installed file
		installHooks(opts({ targets: ["claude"] }));
		const installed = read(".claude", "settings.json");
		const dry = uninstallHooks(opts({ targets: ["claude"], dryRun: true }));
		expect(dry.targets[0].files[0].after).toBe(CLAUDE_SETTINGS);
		expect(read(".claude", "settings.json")).toBe(installed);
	});

	it.runIf(process.platform !== "win32")(
		"edits through a symlink without replacing the link",
		() => {
			mkdirSync(p(".claude"));
			mkdirSync(p("dotfiles"));
			writeFileSync(p("dotfiles", "claude-settings.json"), CLAUDE_SETTINGS);
			symlinkSync(
				p("dotfiles", "claude-settings.json"),
				p(".claude", "settings.json"),
			);
			installHooks(opts({ targets: ["claude"] }));
			expect(read("dotfiles", "claude-settings.json")).toContain(
				"phingoo-attention-hook",
			);
			uninstallHooks(opts({ targets: ["claude"] }));
			expect(read("dotfiles", "claude-settings.json")).toBe(CLAUDE_SETTINGS);
		},
	);
});
