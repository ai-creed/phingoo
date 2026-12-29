import { describe, expect, it } from "vitest";
import { claudeReader } from "../../../../services/attention/screen/claude";
import type { ScreenFrame } from "../../../../services/attention/types";
import { loadIndex, loadScreen, type ScreenFixture } from "./load-screen";

const INDEX = loadIndex("claude");
const CLAUDE_SCREENS = INDEX.map((f) => [f.name, f] as const);

function screen(name: string): ScreenFrame {
	const fixture = INDEX.find((f) => f.name === name);
	if (!fixture) throw new Error(`no fixture named ${name}`);
	return loadScreen("claude", fixture);
}

function screensNamed(pattern: RegExp): ScreenFrame[] {
	const hits = INDEX.filter((f: ScreenFixture) => pattern.test(f.name));
	if (hits.length === 0) throw new Error(`no fixture matches ${pattern}`);
	return hits.map((f) => loadScreen("claude", f));
}

function blank(cols: number, rows: number): ScreenFrame {
	return {
		cols,
		rows,
		lines: Array.from({ length: rows }, () => ""),
		cursorRow: 0,
		cursorCol: 0,
		altScreen: false,
		title: null,
	};
}

const REQUEST_WORDS =
	/Do you want|Would you like to proceed|Type something|Chat about this|requires approval|trust|Security notes|Choose the text style|text style that looks best/gi;

function withoutRequestText(frame: ScreenFrame): ScreenFrame {
	const lines = frame.lines.map((l) => l.replace(REQUEST_WORDS, "..."));
	return { ...frame, lines };
}

const RESUME_LINE = "claude --resume 0f9a1c2e-1234-4abc-8def-0123456789ab";

function insertAt(
	frame: ScreenFrame,
	row: number,
	...added: string[]
): ScreenFrame {
	const lines = [...frame.lines];
	lines.splice(row, 0, ...added);
	const cursorRow =
		frame.cursorRow >= row ? frame.cursorRow + added.length : frame.cursorRow;
	return { ...frame, lines, rows: lines.length, cursorRow };
}

/** The last prompt-looking line is the box; earlier ones are history. */
function boxRow(frame: ScreenFrame): number {
	return frame.lines.map((l) => l.startsWith("❯")).lastIndexOf(true);
}

/** The same screen with `draft` typed in its box, the cursor at the end. */
function withDraft(frame: ScreenFrame, draft: readonly string[]): ScreenFrame {
	const row = boxRow(frame);
	const typed = draft.map((text, i) => `${i === 0 ? "❯" : " "} ${text}`);
	const lines = [...frame.lines];
	lines.splice(row, 1, ...typed);
	return {
		...frame,
		lines,
		rows: lines.length,
		cursorRow: row + typed.length - 1,
		cursorCol: typed[typed.length - 1].length,
	};
}

/** The same screen on a terminal that ends at the cursor's row. */
function cutBelowCursor(frame: ScreenFrame): ScreenFrame {
	const lines = frame.lines.slice(0, frame.cursorRow + 1);
	return { ...frame, lines, rows: lines.length };
}

/** What an earlier run leaves in the scrollback when Claude is started again. */
function relaunched(frame: ScreenFrame): ScreenFrame {
	return insertAt(frame, 0, RESUME_LINE, "user@host:repo$ claude");
}

/** The same screen with its blank rows squeezed out, as on a short terminal. */
function compact(frame: ScreenFrame): ScreenFrame {
	const kept = frame.lines
		.map((line, row) => ({ line, row }))
		.filter(({ line }) => line.trim() !== "");
	return {
		...frame,
		lines: kept.map(({ line }) => line),
		rows: kept.length,
		cursorRow: kept.findIndex(({ row }) => row === frame.cursorRow),
	};
}

describe("claudeReader", () => {
	it.each(["2-1-352-done-hook-sessionstart", "2-1-352-idle-draft"])(
		"an old resume hint above a relaunched Claude is not an exit: %s",
		(name) => {
			expect(claudeReader.read(relaunched(screen(name)))).toEqual({
				state: "idle",
				rule: "claude.idle-prompt",
			});
		},
	);

	it.each([
		["2-1-352-done-hook-stop", "idle", "claude.idle-prompt"],
		["2-1-352-working-hook-userpromptsubmit", "working", "claude.spinner"],
	])(
		"a resume command Claude printed above its live box is not an exit: %s",
		(name, state, rule) => {
			const frame = screen(name);
			expect(
				claudeReader.read(
					insertAt(frame, boxRow(frame) - 1, `  ${RESUME_LINE}`),
				),
			).toEqual({ state, rule });
		},
	);

	it.each([
		["2-1-352-done-hook-stop", "idle", "claude.idle-prompt"],
		["2-1-352-idle-draft", "idle", "claude.idle-prompt"],
		["2-1-352-working-hook-userpromptsubmit", "working", "claude.spinner"],
	])(
		"Claude's exit text pasted into a live box is not an exit: %s",
		(name, state, rule) => {
			for (const draft of [
				["Resume this session with:", RESUME_LINE],
				["Resume this session with:", RESUME_LINE, "what does this mean?"],
				[RESUME_LINE],
			]) {
				expect(claudeReader.read(withDraft(screen(name), draft))).toEqual({
					state,
					rule,
				});
			}
		},
	);

	it("a resume command that a narrowed terminal wrapped to column 0 of the box is not an exit", () => {
		const frame = withDraft(screen("2-1-352-done-hook-stop"), ["see", "x"]);
		const lines = [...frame.lines];
		lines[frame.cursorRow] = RESUME_LINE;
		expect(claudeReader.read({ ...frame, lines })).toEqual({
			state: "idle",
			rule: "claude.idle-prompt",
		});
	});

	it("a pasted exit text is not an exit when the box's closing rule is cut off", () => {
		const frame = screen("2-1-352-done-hook-stop");
		const read = (...draft: string[]) =>
			claudeReader.read(cutBelowCursor(withDraft(frame, draft)));
		const idle = {
			state: "idle",
			rule: "claude.idle-prompt",
			shellLike: true,
		};
		expect(read(RESUME_LINE)).toEqual(idle);
		expect(read("Resume this session with:", RESUME_LINE)).toEqual(idle);
		// Too little of the box is left to recognise it, whatever the draft says.
		const unreadable = { state: "unknown", rule: "none" };
		expect(read("one", "two", "three")).toEqual(unreadable);
		expect(read("Hi", "Resume this session with:", RESUME_LINE)).toEqual(
			unreadable,
		);
	});

	it("only a closed box with the cursor in it is no shell's", () => {
		const frame = withDraft(screen("2-1-352-done-hook-stop"), ["one", "two"]);
		const last = frame.cursorRow;
		const at = (cursorRow: number, cursorCol: number, f = frame) =>
			claudeReader.read({ ...f, cursorRow, cursorCol });
		const own = { state: "idle", rule: "claude.idle-prompt" };
		expect(at(last - 1, 5)).toEqual(own);
		expect(at(last, 5)).toEqual(own);
		expect(at(0, 0)).toEqual(own);
		const either = { ...own, shellLike: true };
		expect(at(last - 3, 2)).toEqual(either);
		expect(at(last + 1, 2)).toEqual(either);
		expect(at(last + 3, 0)).toEqual(either);
		const cut = cutBelowCursor(frame);
		expect(at(last, 5, cut)).toEqual(either);
		expect(at(0, 0, cut)).toEqual(either);
	});

	it("a pasted exit text is not an exit in a draft taller than the box search", () => {
		const frame = screen("2-1-352-done-hook-stop");
		const filler = Array.from({ length: 14 }, (_, i) => `line ${i + 1}`);
		const read = (...draft: string[]) =>
			claudeReader.read(withDraft(frame, draft));
		expect(read(...filler, RESUME_LINE)).toEqual(read(...filler, "the end"));
	});

	it("an old resume hint above a live dialog is not an exit", () => {
		const dialog = compact(
			screen("2-1-352-waiting-driver-forced-dialog-trust"),
		);
		const expected = { state: "waiting", rule: "claude.dialog" };
		expect(claudeReader.read(dialog)).toEqual(expected);
		expect(claudeReader.read(insertAt(dialog, 0, RESUME_LINE))).toEqual(
			expected,
		);
	});

	it.each(CLAUDE_SCREENS)(
		"readers match every selected Claude screen: %s",
		(_name, fixture) => {
			expect(claudeReader.read(loadScreen("claude", fixture))).toEqual(
				fixture.expect,
			);
		},
	);

	it("user menus read as unknown", () => {
		for (const frame of screensNamed(/user-menu/)) {
			expect(claudeReader.read(frame).state).toBe("unknown");
		}
	});

	it("Claude settle times", () => {
		expect(claudeReader.provider).toBe("claude");
		expect(claudeReader.settle).toEqual({
			working: 0,
			waiting: 250,
			idle: 400,
			failed: 500,
		});
	});

	it.each([
		"2-1-352-waiting-hook-permissionrequest-bash",
		"2-1-352-waiting-driver-forced-dialog-trust",
	])("a dialog without request text is a menu: %s", (name) => {
		const frame = screen(name);
		expect(claudeReader.read(frame).state).toBe("waiting");
		expect(claudeReader.read(withoutRequestText(frame))).toEqual({
			state: "menu",
			rule: "claude.unidentified-dialog",
		});
	});

	it("request text above the dialog's rule does not make a menu a wait", () => {
		const rule = "─".repeat(80);
		const lines = [
			"● Do you want me to continue?",
			"",
			rule,
			" Pick one",
			" ❯ 1. Alpha",
			"   2. Beta",
			"",
			" Enter to confirm · Esc to cancel",
		];
		const frame = { ...blank(80, lines.length), lines, cursorRow: 4 };
		expect(claudeReader.read({ ...frame, cursorCol: 1 })).toEqual({
			state: "menu",
			rule: "claude.unidentified-dialog",
		});
	});

	it("a shell prompt under the last frame reads as exited", () => {
		const frame = screen("2-1-352-done-hook-stop");
		let last = frame.lines.length - 1;
		while (last > 0 && frame.lines[last].trim() === "") last--;
		const row = Math.min(last + 1, frame.lines.length - 1);
		const lines = [...frame.lines];
		lines[row] = "user@host:repo$ ";
		expect(
			claudeReader.read({ ...frame, lines, cursorRow: row, cursorCol: 16 }),
		).toEqual({ state: "exited", rule: "claude.exited" });
	});

	/** The exit screen, its input box included, with `added` printed under it. */
	function afterExit(added: readonly string[]): ScreenFrame {
		const lines = [...screen("2-1-301-exited").lines, ...added];
		const cursorRow = lines.length - 1;
		return { ...blank(100, lines.length), lines, cursorRow };
	}

	it("the box of a Claude that quit is never live, however much is printed under it", () => {
		for (let printed = 1; printed <= 40; printed++) {
			const output = Array.from({ length: printed }, (_, i) => `part ${i}`);
			// A command that is still running leaves the cursor on an empty line.
			const { state } = claudeReader.read(afterExit([...output, ""]));
			expect(["exited", "unknown"], `${printed} lines`).toContain(state);
		}
	});

	it.each([
		["2-1-352-waiting-driver-forced-dialog-security", "claude.press-enter"],
		["2-1-352-waiting-driver-forced-dialog-trust", "claude.dialog"],
	])(
		"a dialog under the box of a Claude that quit is read: %s",
		(name, rule) => {
			const dialog = compact(screen(name));
			expect(claudeReader.read(afterExit([...dialog.lines, ""]))).toEqual({
				state: "waiting",
				rule,
			});
		},
	);

	/** `lines` at the top of a small screen without an input box. */
	function boxless(lines: readonly string[], cursorRow: number): ScreenFrame {
		const frame = blank(80, 24);
		return {
			...frame,
			lines: [...lines, ...frame.lines.slice(lines.length)],
			cursorRow,
			cursorCol: 3,
		};
	}

	const QUOTED_SENTENCE = "● The old dialog said “Press Enter to continue”.";

	it.each<[string, string[], number]>([
		[
			"inside a sentence with text below",
			[QUOTED_SENTENCE, "  Removed this message."],
			1,
		],
		["inside the last sentence", [QUOTED_SENTENCE], 1],
		["under an earlier prompt", ["❯ fix the dialog", "", QUOTED_SENTENCE], 3],
		["as a line of a reply", ["● It asks:", "  Press Enter to continue"], 2],
		["as a program's own line", ["Press Enter to continue"], 1],
		[
			"with the cursor on other text",
			["● Done.", " Press Enter to continue"],
			0,
		],
		["above the last row", [" Press Enter to continue", "  1 file"], 2],
	])("a press-enter hint %s is not a wait", (_, lines, cursorRow) => {
		expect(claudeReader.read(boxless(lines, cursorRow))).toEqual({
			state: "unknown",
			rule: "none",
		});
	});

	it("a live press-enter hint is a wait with the cursor under it or on it", () => {
		for (const cursorRow of [2, 3]) {
			expect(
				claudeReader.read(
					boxless(
						[" Security notes:", "", " Press Enter to continue"],
						cursorRow,
					),
				),
			).toEqual({ state: "waiting", rule: "claude.press-enter" });
		}
	});

	it.each([
		["a permission", [" Do you want to proceed?", " ❯ 1. Yes", "   2. No"], 1],
		[
			"the first-run theme picker",
			[
				" Let's get started.",
				" Choose the text style that looks best with your terminal",
				" ❯ 1. Dark mode",
				"   2. Light mode",
			],
			2,
		],
	])(
		"%s drawn without a rule is a wait with the cursor on its option",
		(_, lines, cursorRow) => {
			expect(claudeReader.read(boxless(lines, cursorRow))).toEqual({
				state: "waiting",
				rule: "claude.dialog",
			});
		},
	);

	it.each([
		[
			"a permission",
			[
				"  Do you want to proceed?",
				"  ❯ 1. Yes",
				"    2. No",
				"  Enter to confirm · Esc to cancel",
			],
		],
		[
			"the theme picker",
			[
				"  Let's get started.",
				"  Choose the text style that looks best with your terminal",
				"  ❯ 1. Dark mode",
				"    2. Light mode",
			],
		],
		[
			"a permission with its rule",
			[
				`  ${"─".repeat(40)}`,
				"  Do you want to proceed?",
				"  ❯ 1. Yes",
				"    2. No",
			],
		],
	])(
		"%s quoted in a reply is not a wait, wherever the cursor rests",
		(_, quoted) => {
			for (const lines of [
				["● The log holds:", ...quoted, "● Removed it."],
				// The bullet they belong to has scrolled off.
				quoted,
				[...quoted, "", "● Removed it."],
				["  the dialog of the old version:", "", ...quoted],
			]) {
				for (let row = 0; row <= lines.length; row++) {
					expect(
						claudeReader.read(boxless(lines, row)),
						`row ${row} of ${lines.length}`,
					).toEqual({ state: "unknown", rule: "none" });
				}
			}
		},
	);

	/** A dialog as it stands in a reply or a draft, and one as it was printed. */
	const QUOTED: [string, string[]][] = [
		[
			"a permission",
			[
				"  Do you want to proceed?",
				"  ❯ 1. Yes",
				"    2. No",
				"  Enter to confirm · Esc to cancel",
			],
		],
		[
			"the theme picker",
			[
				"  Let's get started.",
				"  Choose the text style that looks best with your terminal",
				"  ❯ 1. Dark mode",
				"    2. Light mode",
			],
		],
		[
			"a printed permission",
			[
				" Do you want to proceed?",
				" ❯ 1. Yes",
				"   2. No",
				" Enter to confirm · Esc to cancel",
			],
		],
	];
	const OTHER_PROMPTS = [
		"❯ fix the dialog",
		"❯ 1. fix the dialog",
		"❯ 3. fix the dialog",
		" ❯ fix the dialog",
		" ❯ 1. fix the dialog",
		"> go",
		"› go",
	];

	it.each(QUOTED)(
		"%s is not a wait while the cursor is on another prompt",
		(_, quoted) => {
			for (const prompt of OTHER_PROMPTS) {
				for (const lines of [
					[...quoted, prompt],
					[...quoted, "", prompt],
					[prompt, ...quoted],
					[prompt, "", ...quoted],
				]) {
					const row = lines.indexOf(prompt);
					const { state } = claudeReader.read(boxless(lines, row));
					expect(state, lines.join("\n")).toBe("unknown");
				}
			}
		},
	);

	it.each(QUOTED)(
		"%s above the box of a Claude that quit is not a wait",
		(_, quoted) => {
			const rule = "─".repeat(80);
			for (const prompt of OTHER_PROMPTS) {
				const lines = [...quoted, "", rule, "❯ ", rule, "  ? for shortcuts"];
				const frame = boxless([...lines, prompt], lines.length);
				const { state } = claudeReader.read(frame);
				expect(["unknown", "exited"], prompt).toContain(state);
			}
		},
	);

	it.each(QUOTED)("%s in a draft of any height is not a wait", (_, quoted) => {
		const rule = "─".repeat(80);
		const pasted = quoted.map((line) => `  ${line}`);
		for (const before of [0, 5, 14, 40]) {
			const filler = Array.from({ length: before }, (_, i) => `  line ${i}`);
			const draft = ["❯ why this?", ...filler, ...pasted, "  thanks"];
			const lines = [rule, ...draft, rule, "  ? for shortcuts"];
			for (let row = 2 + before; row <= draft.length; row++) {
				const frame = { ...blank(80, lines.length), lines, cursorRow: row };
				const at = `${before} lines before, row ${row}`;
				expect(claudeReader.read({ ...frame, cursorCol: 6 }), at).toEqual({
					state: "idle",
					rule: "claude.idle-prompt",
				});
				// The same draft on a terminal too short for its first or last rows.
				for (const [from, to] of [
					[2, lines.length],
					[0, draft.length + 1],
					[2, draft.length + 1],
				]) {
					const cut = lines.slice(from, to);
					const { state } = claudeReader.read({
						...frame,
						lines: cut,
						rows: cut.length,
						cursorRow: row - from,
						cursorCol: 6,
					});
					expect(state, `${at}, rows ${from} to ${to}`).toBe("unknown");
				}
			}
		}
	});

	it("a dialog without a rule is a wait under what a shell left", () => {
		const rule = "─".repeat(80);
		const dialog = [" Do you want to proceed?", " ❯ 1. Yes", "   2. No"];
		const welcome = Array.from({ length: 13 }, (_, i) => `welcome ${i}`);
		for (const [above, below] of [
			[["❯ claude", ""], []],
			[[rule, "❯ claude", ""], []],
			[[rule, "❯ claude", ...welcome], [rule]],
			[["  Do you want to proceed?", "  ❯ 1. Yes", "    2. No", ""], []],
		]) {
			const lines = [...above, ...dialog, ...below];
			expect(claudeReader.read(boxless(lines, above.length + 1))).toEqual({
				state: "waiting",
				rule: "claude.dialog",
			});
		}
	});

	it("a blank screen is unknown", () => {
		expect(claudeReader.read(blank(80, 24))).toEqual({
			state: "unknown",
			rule: "none",
		});
	});
});
