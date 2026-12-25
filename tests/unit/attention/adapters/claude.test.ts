import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	claudeAdapter,
	readClaudeScreen,
} from "../../../../services/attention/detector/adapters/claude";
import { resolveAdapter } from "../../../../services/attention/detector/adapters/index";
import type { ScreenFrame } from "../../../../services/attention/detector/types";

// Every screen is real: a viewport cut from a corpus recording of Claude
// Code by scripts/attention-bench/drivers/claude-fixtures.ts (`session` and
// `atSec` in index.json say which one). `truth` is the benchmark label at
// that instant. It comes from Claude Code's own hooks and the recording
// driver's keystrokes, never from the adapter under test.
const FIXTURES = path.resolve(__dirname, "../../../fixtures/attention");
const DIR = path.join(FIXTURES, "claude/screens");

type Fixture = {
	name: string;
	cliVersion: string;
	session: string;
	atSec: number;
	cols: number;
	rows: number;
	cursorRow: number;
	cursorCol: number;
	term: string;
	truth: string;
	truthBasis: string;
	note: string | null;
};

const INDEX = JSON.parse(
	readFileSync(path.join(DIR, "index.json"), "utf8"),
) as Fixture[];

function frameOf(file: string, cols: number, rows: number): ScreenFrame {
	const lines = readFileSync(file, "utf8").replace(/\n$/, "").split("\n");
	return {
		cols,
		rows,
		lines,
		cursorRow: 0,
		cursorCol: 0,
		altScreen: false,
		title: null,
	};
}

function frame(f: Fixture): ScreenFrame {
	return {
		...frameOf(path.join(DIR, `${f.name}.txt`), f.cols, f.rows),
		cursorRow: f.cursorRow,
		cursorCol: f.cursorCol,
	};
}

// What the adapter should say for a fixture: the true state, except after
// Claude Code has quit to the shell. The benchmark keeps calling that time
// `done` (a clean exit), while the screen, a dead frame above a shell
// prompt, must read as `unknown` so it cannot be mistaken for a live agent.
function isExited(f: Fixture): boolean {
	return f.truthBasis === "hook.SessionEnd" || /exited$/.test(f.name);
}

function expected(f: Fixture): string {
	return isExited(f) ? "unknown" : f.truth;
}

function fixture(pattern: RegExp): Fixture {
	const hit = INDEX.find((f) => pattern.test(f.name));
	if (!hit) throw new Error(`no fixture matches ${pattern}`);
	return hit;
}

// Screens the adapter is KNOWN to read differently from the truth, each
// with the reason. The test below fails when one of them starts agreeing,
// so this list cannot silently go stale.
const KNOWN_MISSES: Record<string, string> = {};

describe("readClaudeScreen on real screens", () => {
	it("has fixtures for every state and every recorded version", () => {
		expect(INDEX.length).toBeGreaterThan(30);
		for (const state of ["working", "waiting", "done", "failed"]) {
			expect(INDEX.some((f) => f.truth === state)).toBe(true);
		}
		expect(new Set(INDEX.map((f) => f.cliVersion)).size).toBeGreaterThanOrEqual(
			3,
		);
	});

	it.each(
		INDEX.filter((f) => !(f.name in KNOWN_MISSES)).map(
			(f) => [f.name, f] as const,
		),
	)("%s reads as its true state", (_name, f) => {
		expect(readClaudeScreen(frame(f)).state).toBe(expected(f));
	});

	it.each(Object.entries(KNOWN_MISSES))("known miss %s (%s)", (name) => {
		const f = fixture(new RegExp(`^${name}$`));
		expect(readClaudeScreen(frame(f)).state).not.toBe(f.truth);
	});
});

describe("readClaudeScreen rules", () => {
	it("names the question of a permission dialog", () => {
		const r = readClaudeScreen(
			frame(fixture(/waiting-hook-permissionrequest-bash$/)),
		);
		expect(r).toMatchObject({ state: "waiting", rule: "claude.dialog" });
		expect(r.detail).toMatch(/Do you want to proceed\?/);
	});

	it("names the question of an AskUserQuestion form", () => {
		const r = readClaudeScreen(
			frame(fixture(/waiting-hook-permissionrequest-askuserquestion$/)),
		);
		expect(r.state).toBe("waiting");
		expect(r.detail).toMatch(/\?$/);
	});

	it("reads a plan approval as waiting", () => {
		const r = readClaudeScreen(
			frame(fixture(/waiting-hook-permissionrequest-exitplanmode$/)),
		);
		expect(r).toMatchObject({ state: "waiting", rule: "claude.dialog" });
	});

	it("reads the trust, theme and sign-in screens as waiting", () => {
		for (const kind of ["trust", "theme", "login"]) {
			const r = readClaudeScreen(
				frame(fixture(new RegExp(`waiting-driver-forced-dialog-${kind}$`))),
			);
			expect(r.state, kind).toBe("waiting");
		}
	});

	it("reads the spinner as working and carries no detail", () => {
		const r = readClaudeScreen(
			frame(fixture(/working-hook-userpromptsubmit$/)),
		);
		expect(r).toEqual({
			state: "working",
			rule: "claude.spinner",
			detail: null,
		});
	});

	it("reads an API error above the idle prompt as failed, with the error line", () => {
		const r = readClaudeScreen(frame(fixture(/failed-hook-stopfailure$/)));
		expect(r).toMatchObject({ state: "failed", rule: "claude.api-error" });
		expect(r.detail).toMatch(/issue with the selected model/);
	});

	it("keeps a draft with a question mark and numbered options in the input box as done", () => {
		for (const f of INDEX.filter((x) => /idle-draft$/.test(x.name))) {
			expect(readClaudeScreen(frame(f)), f.name).toMatchObject({
				state: "done",
				rule: "claude.idle-prompt",
			});
		}
	});

	it("keeps the slash-command menu and the shortcuts panel as done", () => {
		for (const f of INDEX.filter((x) =>
			/idle-(slash-menu|help)$/.test(x.name),
		)) {
			expect(readClaudeScreen(frame(f)).state, f.name).toBe("done");
		}
	});

	it("reads the ASCII menu cursor of TERM=linux (`>` instead of `❯`)", () => {
		// Cut by the notifier work from a real Claude Code 2.1.358 session.
		const r = readClaudeScreen(
			frameOf(
				path.join(
					FIXTURES,
					"notify/claude-2.1.358-permission-dialog.term-linux.screen.txt",
				),
				80,
				24,
			),
		);
		expect(r).toMatchObject({ state: "waiting", rule: "claude.dialog" });
		expect(r.detail).toBe("Do you want to proceed?");
	});

	it("ignores dialog and spinner look-alikes printed in the transcript", () => {
		const decoys = INDEX.filter((x) => /decoy-/.test(x.name));
		expect(decoys.length).toBeGreaterThan(0);
		for (const f of decoys) {
			const text = readFileSync(path.join(DIR, `${f.name}.txt`), "utf8");
			expect(readClaudeScreen(frame(f)).state, f.name).toBe(f.truth);
			// The look-alike really is on that screen.
			expect(text, f.name).toMatch(
				/Do you want|Would you like|Retry|Maybe later/,
			);
		}
	});

	it("keeps the picker of a slash command the user ran as done", () => {
		// e.g. /release-notes: a short spinner, then a numbered menu.
		const menus = INDEX.filter(
			(x) => /user-menu-/.test(x.name) && x.truth === "done",
		);
		expect(menus.length).toBeGreaterThan(5);
		for (const f of menus) {
			expect(readClaudeScreen(frame(f)).state, f.name).not.toBe("waiting");
		}
	});

	it("keeps a user-opened /model picker as done", () => {
		const r = readClaudeScreen(frame(fixture(/user-menu-model$/)));
		expect(r).toMatchObject({ state: "done", rule: "claude.user-menu" });
	});

	it("reads Claude's own plugin pop-up by what is behind it", () => {
		const popups = INDEX.filter((x) => /popup$/.test(x.name));
		expect(popups.length).toBeGreaterThan(0);
		for (const f of popups) {
			const r = readClaudeScreen(frame(f));
			// Over a running turn the agent is not blocked: working. Over a
			// permission dialog the tool call still waits for approval.
			if (f.truth === "working") {
				expect(r.rule, f.name).toBe("claude.spinner-behind-popup");
			} else if (f.truth === "waiting") {
				expect(r.rule, f.name).toBe("claude.permission-behind-popup");
			}
			expect(r.state, f.name).toBe(f.truth);
		}
	});

	it("returns unknown once Claude has quit to the shell", () => {
		const exited = INDEX.filter(isExited);
		expect(exited.length).toBeGreaterThan(1);
		for (const f of exited) {
			expect(readClaudeScreen(frame(f)), f.name).toMatchObject({
				state: "unknown",
				rule: "claude.exited",
			});
		}
	});

	it("needs the cursor under the box, or the resume hint, to call a frame dead", () => {
		const f = fixture(/done-hook-stop$/);
		const live = frame(f);
		expect(readClaudeScreen(live).state).toBe("done");
		// The same frame with a shell prompt typed under it and the cursor there.
		let last = live.lines.length - 1;
		while (last > 0 && live.lines[last].trim() === "") last--;
		const lines = [...live.lines];
		const row = Math.min(last + 1, lines.length - 1);
		lines[row] = "user@host:repo$ ";
		expect(
			readClaudeScreen({ ...live, lines, cursorRow: row, cursorCol: 16 }).rule,
		).toBe("claude.exited");
	});

	it("returns unknown for an empty screen", () => {
		const blank: ScreenFrame = {
			cols: 80,
			rows: 24,
			lines: Array.from({ length: 24 }, () => ""),
			cursorRow: 0,
			cursorCol: 0,
			altScreen: false,
			title: null,
		};
		expect(readClaudeScreen(blank).state).toBe("unknown");
	});
});

describe("claudeAdapter", () => {
	it("is picked for the claude binary and by title", () => {
		expect(resolveAdapter("claude --model haiku")).toBe(claudeAdapter);
		expect(resolveAdapter("/opt/bin/claude")).toBe(claudeAdapter);
		expect(resolveAdapter(null, "✳ Claude Code")).toBe(claudeAdapter);
		expect(resolveAdapter("claude-helper")).not.toBe(claudeAdapter);
	});
});
