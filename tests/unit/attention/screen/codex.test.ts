import { describe, expect, it } from "vitest";
import { claudeReader } from "../../../../services/attention/screen/claude";
import { codexReader } from "../../../../services/attention/screen/codex";
import { readerFor } from "../../../../services/attention/screen/index";
import type { ScreenFrame } from "../../../../services/attention/types";
import { loadIndex, loadScreen } from "./load-screen";

const INDEX = loadIndex("codex");
const CODEX_SCREENS = INDEX.map((f) => [f.name, f] as const);

const EXIT_LINES = [
	"Disconnected from this task. Any running work continues.",
	"To continue this session, run codex resume 0f9a1c2e-1234-4abc-8def-0123456789ab",
];

function screen(name: string): ScreenFrame {
	const fixture = INDEX.find((f) => f.name === name);
	if (!fixture) throw new Error(`no fixture named ${name}`);
	return loadScreen("codex", fixture);
}

const read = (name: string) => codexReader.read(screen(name));

function frameOf(...lines: string[]): ScreenFrame {
	return {
		cols: 100,
		rows: lines.length,
		lines,
		cursorRow: 0,
		cursorCol: 0,
		altScreen: false,
		title: null,
	};
}

function withLines(frame: ScreenFrame, lines: readonly string[]): ScreenFrame {
	return { ...frame, lines, rows: lines.length };
}

/** The composer is the last `›` line; transcript prompts come before it. */
function composerRow(frame: ScreenFrame): number {
	return frame.lines.map((l) => l.startsWith("›")).lastIndexOf(true);
}

function withLineAbove(frame: ScreenFrame, line: string): ScreenFrame {
	const lines = [...frame.lines];
	lines.splice(composerRow(frame), 0, line, "");
	return withLines(frame, lines);
}

/** The same screen with `draft` in the composer, as Codex indents it. */
function withDraft(frame: ScreenFrame, draft: readonly string[]): ScreenFrame {
	const lines = [...frame.lines];
	lines.splice(
		composerRow(frame),
		1,
		...draft.map((text, i) => `${i === 0 ? "›" : " "} ${text}`),
	);
	return withLines(frame, lines);
}

describe("codexReader", () => {
	it.each(CODEX_SCREENS)(
		"readers match every selected Codex screen: %s",
		(_n, f) => {
			const { state, rule } = codexReader.read(loadScreen("codex", f));
			expect({ state, rule }).toEqual(f.expect);
		},
	);

	it("a reconnect notice reads as unknown", () => {
		expect(read("real-reconnecting-over-approval-0.160.0")).toEqual({
			state: "unknown",
			rule: "codex.reconnecting",
		});
	});

	it("user menus read as unknown", () => {
		for (const name of [
			"user-menu-model-0.150.0",
			"user-menu-permissions-0.150.0",
		]) {
			expect(read(name)).toEqual({
				state: "unknown",
				rule: "codex.user-menu",
			});
		}
	});

	it("the title alone separates streaming from idle", () => {
		const f = screen("working-streaming-title-only-0.150.0");
		expect(codexReader.read(f)).toEqual({
			state: "working",
			rule: "codex.title-spinner",
		});
		expect(codexReader.read({ ...f, title: null })).toEqual({
			state: "idle",
			rule: "codex.idle-composer",
		});
	});

	it("a configuration error in the composer's place is a failure", () => {
		expect(
			codexReader.read(
				frameOf("› Error loading configuration: config.toml is invalid"),
			),
		).toEqual({ state: "failed", rule: "codex.config-error" });
	});

	it("a blank screen is unknown", () => {
		expect(codexReader.read(frameOf("", "", ""))).toEqual({
			state: "unknown",
			rule: "none",
		});
	});

	it("an exit line quoted above a live composer is not an exit", () => {
		const f = withLineAbove(
			screen("idle-composer-0.172.0"),
			"  Disconnected from this task. Any running work continues.",
		);
		expect(codexReader.read(f).state).toBe("idle");
	});

	it.each(EXIT_LINES)(
		"an earlier run's exit line above a live composer is not an exit: %s",
		(exit) => {
			const f = withLineAbove(screen("idle-composer-0.172.0"), exit);
			expect(codexReader.read(f).state).toBe("idle");
		},
	);

	it("a numbered draft below an earlier exit line is still a live composer", () => {
		const f = withDraft(
			withLineAbove(screen("idle-composer-0.172.0"), EXIT_LINES[0]),
			["1. fix the parser"],
		);
		expect(codexReader.read(f).state).not.toBe("exited");
	});

	it.each(EXIT_LINES)(
		"exit text pasted as the first line of a draft is not an exit: %s",
		(exit) => {
			const f = withDraft(screen("idle-composer-0.172.0"), [exit]);
			expect(codexReader.read(f).state).toBe("idle");
		},
	);

	it.each(EXIT_LINES)(
		"exit text pasted on a draft's continuation line is not an exit: %s",
		(exit) => {
			const f = withDraft(screen("idle-composer-0.172.0"), [
				"why did codex print this?",
				exit,
			]);
			expect(codexReader.read(f).state).toBe("idle");
		},
	);

	it.each(EXIT_LINES)(
		"an earlier run's exit line above a live approval dialog is not an exit: %s",
		(exit) => {
			const f = screen("approval-command-0.172.0");
			const lines = f.lines.filter((l) => l.trim() !== "");
			const title = lines.findIndex((l) => l.includes("Would you like"));
			lines.splice(title, 0, exit);
			const found = codexReader.read(withLines(f, lines));
			expect(found).toMatchObject({ state: "waiting", rule: "codex.approval" });
			expect(found.shellLike).toBeUndefined();
			// Below what a shell printed the cursor is in column 0. That tells only
			// where an exit line stands above, as a version could leave it there.
			const cursorRow = lines.length;
			const { state } = codexReader.read({ ...withLines(f, lines), cursorRow });
			expect(state).toBe("exited");
			lines.splice(title, 1);
			expect(codexReader.read({ ...withLines(f, lines), cursorRow })).toEqual({
				state: "waiting",
				rule: "codex.approval",
			});
		},
	);

	it.each(EXIT_LINES)(
		"below an exit line, what a shell can print is no agent: %s",
		(exit) => {
			for (const text of [
				"• Working (2s • esc to interrupt)",
				"  esc to interrupt",
				"› ",
				"› npm test",
				"• Reconnecting to server… (2s)",
			])
				expect(codexReader.read(frameOf(exit, "", text)).state).toBe("exited");
		},
	);

	it.each(EXIT_LINES)(
		"below an exit line, what no reader knows stays unknown wherever the cursor is: %s",
		(exit) => {
			const lines = [exit, "$ codex", "codex: command not found", ""];
			for (const cursorCol of [0, 2]) {
				const frame = { ...frameOf(...lines), cursorRow: 3, cursorCol };
				expect(codexReader.read(frame).exit?.otherwise).toEqual({
					state: "unknown",
					rule: "none",
				});
			}
		},
	);

	it("an exit line wins over a title still spinning", () => {
		const f = { ...screen("exited-0.150.0"), title: "⠋ codex-delta-flags" };
		expect(codexReader.read(f)).toMatchObject({
			state: "exited",
			rule: "codex.exited",
		});
	});

	it("an exit line counts only within the last 12 content rows", () => {
		const after = (count: number) =>
			frameOf(EXIT_LINES[0], ...Array<string>(count).fill("$ ls"));
		expect(codexReader.read(after(11)).state).toBe("exited");
		expect(codexReader.read(after(12)).state).toBe("unknown");
	});

	it.each([
		[
			"an approval",
			[
				"  Would you like to run the following command?",
				"",
				"  › 1. Yes, proceed (y)",
				"    2. No, and tell Codex what to do differently (esc)",
				"",
				"  Press enter to confirm or esc to cancel",
			],
		],
		[
			"a question form",
			[
				"  Question 1/1 (1 unanswered)",
				"  Which database should the migration target?",
				"  › 1. Postgres",
				"  tab to add notes | enter to submit answer | esc to interrupt",
			],
		],
		[
			"a question form's hint in a sentence",
			[
				"  Question 1/1 (1 unanswered)",
				"  Its last line says enter to submit answer",
			],
		],
	])("%s quoted in a reply is not a wait", (_, quoted) => {
		const f = frameOf("• The log holds:", "", ...quoted, "");
		const cursorRow = f.lines.length - 1;
		expect(codexReader.read({ ...f, cursorRow }).state).toBe("unknown");
	});

	it("a question form in a draft without a footer is not a wait", () => {
		const form = [
			"Question 1/1 (1 unanswered)",
			"Which database should the migration target?",
			"› 1. Postgres",
			"tab to add notes | enter to submit answer | esc to interrupt",
		];
		// Copied with its indentation, without it, or from its first letter on.
		const own = form.map((line) => `  ${line}`);
		const copies = [own, form, [form[0], ...own.slice(1)]];
		for (const copy of copies) {
			for (const before of [[], ["why this?"], ["why this?", ""]]) {
				const separate = before.at(-1) === "";
				if (separate && copy === form) continue;
				const draft = [...before, ...copy];
				const lines = draft.map((text, i) => `${i === 0 ? "›" : " "} ${text}`);
				for (let cursorRow = 0; cursorRow < lines.length; cursorRow++) {
					const frame = { ...frameOf(...lines), cursorRow, cursorCol: 4 };
					const { state } = codexReader.read(frame);
					expect(state, lines.join("\n")).not.toBe("waiting");
				}
			}
		}
	});

	it("only a composer with its footer and the cursor in it is no shell's", () => {
		const f = screen("idle-composer-0.172.0");
		const row = composerRow(f);
		const at = (cursorRow: number, cursorCol: number, frame = f) =>
			codexReader.read({ ...frame, cursorRow, cursorCol });
		const own = { state: "idle", rule: "codex.idle-composer" };
		const draft = withDraft(f, ["fix the parser", "and its tests"]);
		expect(at(row, 2)).toEqual(own);
		expect(at(row, 16, draft)).toEqual(own);
		expect(at(row + 1, 15, draft)).toEqual(own);
		const either = { ...own, shellLike: true };
		expect(at(row, 0)).toEqual(either);
		expect(at(row - 1, 2)).toEqual(either);
		expect(at(f.lines.length - 1, 2)).toEqual(either);
		const over = f.lines.slice(0, row + 1);
		for (const below of [
			[],
			["", ""],
			["  2 passed"],
			["running", "  2 passed"],
			["", "2 passed"],
			["", "      2 passed"],
		]) {
			const cut = withLines(f, [...over, ...below]);
			expect(at(row, 2, cut), below.join("\n")).toEqual(either);
			expect(at(0, 0, cut), below.join("\n")).toEqual(either);
		}
	});

	it("Codex settle times", () => {
		expect(codexReader.settle).toEqual({
			working: 50,
			waiting: 250,
			idle: 250,
			failed: 500,
		});
	});
});

describe("readerFor", () => {
	it("returns the provider's reader", () => {
		expect(readerFor("claude")).toBe(claudeReader);
		expect(readerFor("codex")).toBe(codexReader);
	});
});
