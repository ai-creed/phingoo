// @vitest-environment node
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as parseToml } from "smol-toml";
import { describe, expect, it } from "vitest";
import {
	findTopLevelNotify,
	hasPhingooNotify,
	NOTIFY_COMMENT,
	planCodexNotify,
} from "../../../../services/attention/hook-installer/codex-notify";

const plan = (
	text: string | null,
	action: "install" | "uninstall" = "install",
) => {
	const p = planCodexNotify(text, action);
	if (!p.ok) throw new Error(p.error);
	return p.after ?? "";
};
const notifyOf = (text: string) =>
	(parseToml(text) as { notify?: string[] }).notify;

const USER_CONFIG = `# my codex config
model = "gpt-5.5"   # the good one
approval_policy = "on-request"

[tui]
notifications = true

[projects."/home/me/repo"]
trust_level = "trusted"
`;

describe("planCodexNotify", () => {
	it("adds notify at the top level of a config that has none, and removes it exactly", () => {
		const out = plan(USER_CONFIG);
		expect(out.startsWith(`${NOTIFY_COMMENT}\nnotify = ["sh", "-c", `)).toBe(
			true,
		);
		expect(out.endsWith(USER_CONFIG)).toBe(true);
		const n = notifyOf(out) ?? [];
		expect(n.slice(0, 2)).toEqual(["sh", "-c"]);
		expect(n[3]).toBe("phingoo-attention-hook-v1");
		expect(n).toHaveLength(4);
		expect(hasPhingooNotify(out)).toBe(true);
		expect(plan(out)).toBe(out); // idempotent
		expect(plan(out, "uninstall")).toBe(USER_CONFIG);
	});

	it("works on a missing or empty config", () => {
		const out = plan(null);
		expect(notifyOf(out)).toHaveLength(4);
		expect(plan(out, "uninstall")).toBe("");
	});

	it("chains a notify the user already set, instead of replacing it", () => {
		const user = USER_CONFIG.replace(
			'approval_policy = "on-request"\n',
			'approval_policy = "on-request"\nnotify = ["notify-send", "Codex"]  # mine\n',
		);
		const out = plan(user);
		const n = notifyOf(out) ?? [];
		expect(n.slice(4)).toEqual(["notify-send", "Codex"]);
		expect(n[3]).toBe("phingoo-attention-hook-v1");
		expect(out).toContain("  # mine\n"); // trailing comment kept
		expect(out).toContain('model = "gpt-5.5"   # the good one');
		expect(plan(out)).toBe(out);
		const back = plan(out, "uninstall");
		expect(back).toBe(user);
		expect(notifyOf(back)).toEqual(["notify-send", "Codex"]);
	});

	it.runIf(process.platform !== "win32")(
		"the chained command really runs the user's notifier (executed)",
		() => {
			const dir = mkdtempSync(join(tmpdir(), "phingoo-chain-"));
			const seen = join(dir, "seen");
			const out = plan(
				`notify = ["sh", "-c", "printf %s \\"$1\\" > ${seen}", "user-notifier"]\n`,
			);
			const argv = notifyOf(out) ?? [];
			execFileSync(
				argv[0],
				[...argv.slice(1), '{"type":"agent-turn-complete","thread-id":"t"}'],
				{
					env: {
						PATH: process.env.PATH ?? "",
						HOME: dir,
						PHINGOO_ATTENTION_DIR: join(dir, "att"),
					},
				},
			);
			expect(readFileSync(seen, "utf8")).toBe(
				'{"type":"agent-turn-complete","thread-id":"t"}',
			);
			expect(
				readFileSync(join(dir, "att", "spool", "codex.jsonl"), "utf8"),
			).toContain('"thread-id":"t"');
			rmSync(dir, { recursive: true, force: true });
		},
	);

	it("handles a multi-line notify array with awkward strings", () => {
		const user = `notify = [
  "bash",   # interpreter ] not the end
  "-lc",
  'echo "]" # not a comment',
]
model = "o"

[features]
x = true
`;
		const out = plan(user);
		expect(notifyOf(out)?.slice(4)).toEqual([
			"bash",
			"-lc",
			'echo "]" # not a comment',
		]);
		expect((parseToml(out) as { model: string }).model).toBe("o");
		const back = plan(out, "uninstall");
		expect(notifyOf(back)).toEqual(["bash", "-lc", 'echo "]" # not a comment']);
		expect(back).toContain('model = "o"\n\n[features]\nx = true\n');
	});

	it("is not fooled by a notify key inside a table", () => {
		const user = [
			'model = "o"',
			"",
			"[tui]",
			'notify = ["not", "top-level"]',
			"",
		].join("\n");
		expect(findTopLevelNotify(user)).toBeNull();
		const out = plan(user);
		const parsed = parseToml(out) as {
			notify: string[];
			tui: { notify: string[] };
		};
		expect(parsed.tui.notify).toEqual(["not", "top-level"]);
		expect(parsed.notify).toHaveLength(4);
		expect(plan(out, "uninstall")).toBe(user);
	});

	it("uninstall leaves a config without our hook alone", () => {
		const user = 'notify = ["mine"]\n';
		expect(plan(user, "uninstall")).toBe(user);
		expect(hasPhingooNotify(user)).toBe(false);
	});

	it("refuses what it cannot edit safely", () => {
		expect(planCodexNotify("model = \n[broken", "install")).toMatchObject({
			ok: false,
		});
		expect(
			planCodexNotify('notify = "just a string"\n', "install"),
		).toMatchObject({
			ok: false,
			error: "`notify` is not an array of strings",
		});
		expect(planCodexNotify("notify = [1, 2]\n", "install")).toMatchObject({
			ok: false,
		});
	});

	it("keeps CRLF files CRLF", () => {
		const user = 'model = "o"\r\n[tui]\r\nx = 1\r\n';
		const out = plan(user);
		expect(out.split("\r\n").length).toBe(out.split("\n").length);
		expect(plan(out, "uninstall")).toBe(user);
	});
});
