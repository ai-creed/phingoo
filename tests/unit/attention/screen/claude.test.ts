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

const ruled = (...lines: string[]) => ["─".repeat(80), ...lines];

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
			const found = claudeReader.read(relaunched(screen(name)));
			expect(found).toMatchObject({
				state: "idle",
				rule: "claude.idle-prompt",
			});
			expect(found.shellLike).toBeUndefined();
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

	it("a resume command that wrapped over two rows of the box is not an exit", () => {
		const frame = withDraft(screen("2-1-352-done-hook-stop"), ["x", "y", "z"]);
		const lines = [...frame.lines];
		const row = frame.cursorRow - 1;
		const model = "m".repeat(frame.cols - RESUME_LINE.length);
		const long = RESUME_LINE.replace("claude", `claude --model ${model}`);
		lines[row] = long.slice(0, frame.cols);
		lines[row + 1] = long.slice(frame.cols);
		expect(lines[row + 1]).not.toBe("");
		expect(claudeReader.read({ ...frame, lines })).toEqual({
			state: "idle",
			rule: "claude.idle-prompt",
		});
	});

	it("rows that end before the pane does are no wrapped exit line", () => {
		const at = RESUME_LINE.indexOf("0f9a");
		const lines = [RESUME_LINE.slice(0, at), RESUME_LINE.slice(at), "$ "];
		const frame = { ...screen("2-1-352-exited"), lines, cursorRow: 2 };
		expect(claudeReader.read({ ...frame, cols: 40 }).state).toBe("unknown");
		const told = ["claude said", RESUME_LINE.replace("claude", "try"), "$ "];
		const wide = { ...frame, lines: told, cols: 100 };
		expect(claudeReader.read(wide).state).toBe("unknown");

		const found = claudeReader.read({ ...frame, cols: at });
		expect(found.state).toBe("exited");
		expect(found.exit?.lines).toEqual([{ first: 0, last: 1 }]);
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
		expect(claudeReader.read(insertAt(dialog, 0, RESUME_LINE))).toMatchObject(
			expected,
		);
	});

	it.each(CLAUDE_SCREENS)(
		"readers match every selected Claude screen: %s",
		(_name, fixture) => {
			const { state, rule } = claudeReader.read(loadScreen("claude", fixture));
			expect({ state, rule }).toEqual(fixture.expect);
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

	it("a dialog under the box of a Claude that quit is read", () => {
		const dialog = compact(
			screen("2-1-352-waiting-driver-forced-dialog-trust"),
		);
		const frame = afterExit([...dialog.lines, ""]);
		const { cursorCol } = dialog;
		const cursorRow = frame.cursorRow - dialog.lines.length + dialog.cursorRow;
		expect(claudeReader.read({ ...frame, cursorRow, cursorCol })).toMatchObject(
			{ state: "waiting", rule: "claude.dialog" },
		);
		// The exit line is too far up to say it alone.
		expect(claudeReader.read(frame).state).toBe("unknown");
	});

	it.each([
		["a box without its end", [...ruled("❯ "), ""]],
		["a spinner", ["✽ Crafting… (6s · ↓ 777 tokens)"]],
		["a panel without options", ["  Settings  Status  Config  Usage"]],
		[
			"a press-enter hint",
			[" Security notes:", " Press Enter to continue", ""],
		],
	])(
		"below an exit line, what a shell can print is no agent: %s",
		(_, text) => {
			const lines = [RESUME_LINE, ...text];
			const cursorRow = lines.length - 1;
			const frame = { ...boxless(lines, cursorRow), cursorCol: 0 };
			expect(claudeReader.read(frame).state).toBe("exited");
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
			[["● Done.", "", RESUME_LINE, "$ claude", ""], []],
			[[rule, "❯ claude", ""], []],
			[[rule, "❯ claude", ...welcome], [rule]],
			[["  Do you want to proceed?", "  ❯ 1. Yes", "    2. No", ""], []],
		]) {
			const lines = [...above, ...dialog, ...below];
			expect(claudeReader.read(boxless(lines, above.length + 1))).toMatchObject(
				{ state: "waiting", rule: "claude.dialog" },
			);
		}
	});

	const RULES = ["─", "▔"].map((char) => char.repeat(80));
	/** What can stand above a quoted dialog whose bullet has scrolled away. */
	const ABOVE_QUOTE = [
		[],
		["  the old version asked:", ""],
		...RULES.flatMap((rule) => [
			[rule],
			["  the old version asked:", rule],
			[rule, "❯ show it", ""],
		]),
	];
	/** The question form of 2.1.118 to 2.1.301; 2.1.352 draws it two spaces in. */
	const QUESTION_FORM = [
		"☐ Database",
		"",
		"Which database should the migration target?",
		"",
		"❯ 1. Postgres",
		"     Runs in production already",
		"  2. SQLite",
		"     One file, no server",
		"  3. Type something.",
		"─".repeat(80),
		"  4. Chat about this",
		"",
		"Enter to select · ↑/↓ to navigate · Esc to cancel",
	];
	const indented = (lines: readonly string[], by: number) =>
		lines.map((line) => (/^─|^$/.test(line) ? line : " ".repeat(by) + line));

	it.each([
		...QUOTED.slice(0, 2),
		["a question form", indented(QUESTION_FORM, 2)] as [string, string[]],
	])(
		"%s in a reply is not a wait under any rule while the cursor is below it",
		(_, quoted) => {
			for (const above of ABOVE_QUOTE) {
				for (const gap of [[], [""]]) {
					const further = ["  ❯ fix the dialog", "  ❯ 5. fix the dialog"];
					for (const prompt of [...OTHER_PROMPTS, ...further, ""]) {
						const lines = [...above, ...quoted, ...gap, prompt];
						const { state } = claudeReader.read(
							boxless(lines, lines.length - 1),
						);
						// Between two rules it can also pass for an input box.
						expect(["unknown", "idle"], lines.join("\n")).toContain(state);
					}
				}
			}
		},
	);

	it("a prompt under a numbered list of a reply is not a wait", () => {
		for (const above of ABOVE_QUOTE) {
			for (const list of [
				["  1. Fix the test", "  2. Run it"],
				["  1. Fix the test", "", "  2. Run it", ""],
				["   1. Fix the test", "   2. Run it"],
			]) {
				for (const prompt of ["❯ 3. do both", " ❯ 3. do both"]) {
					const lines = [...above, ...list, prompt];
					const { state } = claudeReader.read(boxless(lines, lines.length - 1));
					expect(state, lines.join("\n")).toBe("unknown");
				}
			}
		}
	});

	it("a list in a draft whose box is cut off above is not a wait", () => {
		const rule = "─".repeat(80);
		for (const draft of [
			["❯ 1. Fix the test", "  2. Run it"],
			["❯ 1. Fix the test", "  2. Run it", "  Enter to select"],
			[...indented(QUOTED[0][1], 2).slice(1), "  thanks"],
			indented(QUOTED[0][1], 2).slice(1),
		]) {
			const lines = [...draft, rule, "  ? for shortcuts"];
			for (const [row, line] of draft.entries()) {
				for (let col = 2; col <= line.length; col++) {
					const frame = { ...boxless(lines, row), cursorCol: col };
					const { state } = claudeReader.read(frame);
					expect(state, `${line} at ${col}`).toBe("unknown");
				}
			}
		}
	});

	/** What a shell shows before Claude is started; ` >` can also be printed. */
	const SHELL_LINES = [
		["❯ claude"],
		[" ❯ claude"],
		[" > claude"],
		["> claude"],
		[" ❯ 1. claude", ""],
		[" >  NX   Successfully ran target build", "$ claude"],
		["─".repeat(80), "❯ claude"],
		["─".repeat(80), " ❯ claude", ""],
	];

	it.each([
		["2-1-352-waiting-driver-forced-dialog-theme", "claude.dialog"],
		["2-1-352-waiting-driver-forced-dialog-security", "claude.press-enter"],
		["2-1-352-waiting-driver-forced-dialog-trust", "claude.dialog"],
		[
			"2-1-118-waiting-driver-forced-dialog-login",
			"claude.unidentified-dialog",
		],
		["2-1-352-waiting-hook-permissionrequest-bash", "claude.dialog"],
	])("marks above a live dialog say nothing of it: %s", (name, rule) => {
		const frame = compact(screen(name));
		// The security notes keep the cursor on the empty line below them.
		const cursorRow =
			frame.cursorRow < 0 ? frame.lines.length : frame.cursorRow;
		const dialog = { ...frame, lines: [...frame.lines, ""], cursorRow };
		for (const shell of SHELL_LINES) {
			const { rule: found } = claudeReader.read(insertAt(dialog, 0, ...shell));
			expect(found, shell.join("\n")).toBe(rule);
		}
	});

	it.each([0, 1, 2, 3])(
		"a question form %i spaces in is a wait with and without its top rows",
		(by) => {
			const form = ["─".repeat(80), ...indented(QUESTION_FORM, by)];
			const mark = form.findIndex((line) => line.includes("❯"));
			for (let cut = 0; cut <= mark; cut++) {
				const lines = form.slice(cut);
				// Without its rule its first rows have left the screen, and with
				// them all that stood above.
				for (const above of cut > 0 ? [[]] : [[], ...SHELL_LINES]) {
					const frame = boxless(
						[...above, ...lines],
						above.length + mark - cut,
					);
					expect(
						claudeReader.read({ ...frame, cursorCol: by }),
						`${cut} rows cut, below ${above.join(" / ")}`,
					).toEqual({ state: "waiting", rule: "claude.dialog" });
				}
			}
		},
	);

	it("any option of a live list can be the selected one", () => {
		const rule = "─".repeat(80);
		const texts = ["Postgres", "SQLite", "Type something."];
		for (const by of [0, 1, 2, 3]) {
			const pad = " ".repeat(by);
			for (const selected of texts.keys()) {
				const lines = [
					...(by < 2 ? [] : [rule]),
					`${pad}Which database?`,
					...texts.map(
						(text, i) =>
							`${pad}${i === selected ? "❯" : " "} ${i + 1}. ${text}`,
					),
					"",
					`${pad}Enter to select · Esc to cancel`,
				];
				const first = lines.length - 5;
				for (const row of texts.keys()) {
					const { state } = claudeReader.read(boxless(lines, first + row));
					expect(state, `${by} in, ${selected} selected, on ${row}`).toBe(
						row === selected ? "waiting" : "unknown",
					);
				}
			}
		}
	});

	const PLAN = [
		"Ready to code?",
		"",
		"Would you like to proceed?",
		"",
		"❯ 1. Yes, and auto-accept edits",
		"  2. Yes, manually approve edits",
		"  3. Tell Claude what to change",
		"     shift+tab to approve with this feedback",
		"",
		"ctrl-g to edit in VS Code · ~/.claude/plans/x.md",
	];
	const SEVERAL_ANSWERS = [
		"←  ☐ Database  ✔ Submit  →",
		"",
		"Which databases should the migration target?",
		"",
		"❯ 1. [ ] Postgres",
		"     Runs in production already",
		"  2. [ ] SQLite",
		"  3. [ ] Type something",
		"     Submit",
		"─".repeat(80),
		"  4. Chat about this",
		"",
		"Enter to select · ↑/↓ to navigate · Esc to cancel",
	];
	const ALL_ANSWERED = [
		"←  ☒ Database  ✔ Submit  →",
		"",
		"Review your answers",
		"",
		"Ready to submit your answers?",
		"",
		"❯ 1. Submit answers",
		"  2. Cancel",
	];
	const TRUST = [
		"Is this a project you created or one you trust?",
		"",
		"❯ Yes, I trust this folder",
		"  No, exit",
		"",
		"Enter to confirm · Esc to cancel",
	];
	const KEY_HINT = /\b(?:enter to|esc to|tab to|ctrl-g to)\b/i;
	const OPTION_LINE = /^\s*(?:❯\s*)?(?:\d+\. \S|Submit$|Yes, I trust|No, exit)/;

	/** `dialog` with each of its options selected in turn, the cursor on its mark. */
	function eachSelected(dialog: readonly string[]) {
		const col = dialog.find((line) => line.includes("❯"))!.indexOf("❯");
		const bare = dialog.map((line) => line.replace("❯", " "));
		const rows = [...bare.keys()].filter((i) => OPTION_LINE.test(bare[i]));
		return rows.map((row) => {
			const lines = [...bare];
			lines[row] = `${" ".repeat(col)}❯${bare[row].slice(col + 1)}`;
			return { lines, row, col };
		});
	}

	const lastRow = (lines: readonly string[], pattern: RegExp) =>
		lines.map((line) => pattern.test(line)).lastIndexOf(true);
	/** The dialog of a recorded screen, below its rule. */
	const drawn = (name: string) => {
		const { lines, cursorRow } = compact(screen(name));
		return lines.slice(lastRow(lines.slice(0, cursorRow), /^─/) + 1);
	};

	it.each<[string, string[]]>([
		["a plan", PLAN],
		["a question", QUESTION_FORM],
		["a question with several answers", SEVERAL_ANSWERS],
		[
			"a question with a blank line above its Submit",
			[...SEVERAL_ANSWERS.slice(0, 8), "", ...SEVERAL_ANSWERS.slice(8)],
		],
		["the end of a question", ALL_ANSWERED],
		["a folder's trust", TRUST],
		[
			"a recorded permission",
			drawn("2-1-352-waiting-hook-permissionrequest-bash"),
		],
	])("%s is a wait whichever of its options is selected", (_, dialog) => {
		const own = dialog.find((line) => line.includes("❯"))!.indexOf("❯");
		const flush = dialog.map((l) => l.slice(Math.min(own, l.search(/\S|$/))));
		const lastOption = lastRow(flush, OPTION_LINE);
		const wrapped = (line: string) =>
			/^\s*(?:❯\s*)?\d\./.test(line)
				? [line, "     when the table grows to a size of", "     > 10 GB"]
				: [line];
		const withoutHint = [
			flush.filter((line) => !KEY_HINT.test(line)),
			flush.slice(0, lastOption + 1),
			flush.slice(0, lastOption + 1).flatMap(wrapped),
		];
		for (const form of [
			flush,
			flush.flatMap(wrapped),
			...(dialog === TRUST ? [] : withoutHint),
		]) {
			for (const by of [0, 1, 2, 3]) {
				const options = eachSelected(indented(form, by));
				expect(options.length).toBeGreaterThan(1);
				for (const { lines, row, col } of options) {
					// Right under a rule and with nothing below, it passes for an input box.
					const isEnd = !lines.slice(row + 1).some((line) => line.trim());
					if (isEnd && /^─/.test(lines[row - 1])) continue;
					const read = (above: readonly string[], from = 0) =>
						claudeReader.read({
							...boxless(
								[...above, ...lines.slice(from)],
								above.length + row - from,
							),
							cursorCol: col,
						}).state;
					const at = `${by} in, row ${row} of\n${lines.join("\n")}`;
					const rule = "─".repeat(80);
					expect(read([rule]), at).toMatch(/waiting|menu/);
					for (const shell of SHELL_LINES)
						expect(read([...shell, rule]), at).toMatch(/waiting|menu/);
					// On a short terminal its first rows have left the screen. With its
					// other options gone too, only the key hint tells.
					const first = options[0].row;
					for (let from = 0; from <= Math.min(row - 1, first); from++)
						expect(read([], from), `${from} cut, ${at}`).toMatch(
							/waiting|menu/,
						);
				}
			}
		}
	});

	it("a list without numbers and without its key hint is not a wait, wherever on it the cursor is", () => {
		const rule = "─".repeat(80);
		const withoutHint = TRUST.slice(0, 4);
		for (const list of [
			withoutHint,
			[...withoutHint, "", "↑/↓ to select · x to stop · Esc to close"],
			["> The old dialog asked:", "  whether to go on"],
		]) {
			for (const by of [0, 1, 2, 3]) {
				const row = list.findIndex((line) => /^[❯>]/.test(line));
				for (const above of [[], [rule]]) {
					// A quotation right under a rule can also pass for an input box.
					if (row === 0 && above.length > 0) continue;
					const lines = [...above, ...indented(list, by)];
					for (const col of [by, by + 2, by + 9]) {
						const frame = boxless(lines, above.length + row);
						const { state } = claudeReader.read({ ...frame, cursorCol: col });
						expect(state, `${col} on\n${lines.join("\n")}`).toBe("unknown");
					}
				}
			}
		}
	});

	it("a plan is a wait with the cursor in the text of its last option, as long as it goes on below", () => {
		const rule = "─".repeat(80);
		const option = "❯ 3. Tell Claude what to change";
		const typed = "❯ 3. Keep the old name of the table";
		for (const text of [[option], [typed], [typed, "     and its index"]]) {
			for (const by of [0, 1, 2, 3]) {
				const head = [
					...PLAN.slice(0, 4),
					"  1. Yes, and auto-accept edits",
					"  2. Yes, manually approve edits",
				];
				const own = indented([...head, ...text], by);
				const rest = indented(PLAN.slice(7), by);
				const row = head.length;
				const read = (lines: readonly string[], cursorCol: number) =>
					claudeReader.read({ ...boxless(lines, row + 1), cursorCol }).state;
				for (const col of [by + 2, by + 5, by + text[0].length]) {
					const at = `${by} in, column ${col} of ${text.join(" / ")}`;
					expect(read([rule, ...own, ...rest], col), at).toBe("waiting");
					// Without its own lines below, it is a prompt under a quoted list.
					for (const other of [
						[],
						["", rule],
						["and the rest"],
						["", "", `${" ".repeat(by + 1)}and other text`],
					]) {
						expect(read([rule, ...own, ...other], col), at).toBe("unknown");
					}
				}
			}
		}
	});

	it("in column 0 the options below the selected one count only under a dialog's rule, unless the cursor is on the mark", () => {
		const rule = "─".repeat(80);
		const at = (above: readonly string[], cursorCol: number) =>
			claudeReader.read({
				...boxless([...above, ...ALL_ANSWERED], above.length + 6),
				cursorCol,
			}).state;
		for (const col of [0, 2, 3, 12]) {
			expect(at([rule], col), `ruled, ${col}`).toBe("menu");
			expect(at([], col), `${col}`).toBe(col === 0 ? "menu" : "unknown");
		}
	});

	it("the next number does not make a prompt the last option of a list above it", () => {
		const lists = [
			["  1. Fix the test", "  2. Run it"],
			["   1. Fix the test", "   2. Run it"],
			[" Do you want to proceed?", " ❯ 1. Yes", "   2. No"],
			indented(PLAN, 1),
			["  Do you want to proceed?", "  ❯ 1. Yes", "    2. No"],
		];
		for (const list of lists) {
			const next = list.filter((line) => OPTION_LINE.test(line)).length + 1;
			for (const above of ABOVE_QUOTE) {
				for (const gap of [[], [""]]) {
					for (const by of [0, 1, 2]) {
						const prompt = `${" ".repeat(by)}❯ ${next}. do both`;
						const lines = [...above, ...list, ...gap, prompt];
						const row = lines.length - 1;
						// Behind its mark, at its end, and on the empty line below it.
						for (const [cursorRow, cursorCol] of [
							[row, by + 2],
							[row, prompt.length],
							...[0, 1, 2, 3].map((col) => [row + 1, col]),
						]) {
							const frame = boxless(lines, cursorRow);
							const { state } = claudeReader.read({ ...frame, cursorCol });
							expect(["unknown", "idle"], lines.join("\n")).toContain(state);
						}
					}
				}
			}
		}
	});

	it("a marked line that is not a form's Submit is no option of the list around it", () => {
		for (const [marked, col] of [
			["   > out.log", 3],
			["❯ do both", 0],
			["❯   do both", 0],
		] as const) {
			const lines = ["  1. Fix the test", "  2. Run it", marked];
			for (const below of [[], ["  3. Check it"]]) {
				const frame = boxless([...lines, ...below], 2);
				const { state } = claudeReader.read({ ...frame, cursorCol: col });
				expect(state, marked).toBe("unknown");
			}
		}
	});

	it("only options whose numbers follow each other are one list", () => {
		for (const lines of [
			["   1. Fix the test", "", "   Which one is first?", "", " ❯ 2. Run it"],
			["   1. Fix the test", "", " ❯ 3. Run it"],
			["   2. Run it", " ❯ 2. Run it"],
		]) {
			const row = lines.length - 1;
			const frame = { ...boxless(lines, row), cursorCol: 1 };
			expect(claudeReader.read(frame).state, lines.join("\n")).toBe("unknown");
		}
		const prompt = [" ❯ fix it", "   1. The test", "   2. Its run"];
		const { state } = claudeReader.read(
			boxless([...prompt, "", " Esc to cancel"], 0),
		);
		expect(state).toBe("unknown");
	});

	it("a dialog quoted under a bullet that is still on the screen is not a wait, wherever the cursor is", () => {
		for (const by of [0, 1, 2]) {
			for (const form of [QUESTION_FORM, SEVERAL_ANSWERS, PLAN]) {
				for (const between of [0, 26, 45]) {
					const filler = Array.from(
						{ length: between },
						(_, i) => `  line ${i}`,
					);
					const above = ["● It asked:", ...filler];
					for (const { lines, row, col } of eachSelected(indented(form, by))) {
						for (const at of eachSelected(lines).map((o) => o.row)) {
							const frame = boxless([...above, ...lines], above.length + at);
							const { state } = claudeReader.read({ ...frame, cursorCol: col });
							expect(state, `${by} in, ${between}, ${row}, ${at}`).toBe(
								"unknown",
							);
						}
					}
				}
			}
		}
	});

	it.each([
		["below the mark", QUOTED[0][1], 2],
		[
			"on the mark, 62 rows below the reply's bullet",
			[
				"● It asked:",
				...Array.from({ length: 61 }, (_, i) => `  line ${i}`),
				...QUOTED[0][1],
			],
			63,
		],
	])("a quoted dialog with the cursor %s is not a wait", (_, lines, row) => {
		const frame = { ...boxless(lines, row), rows: 80, cursorCol: 2 };
		expect(claudeReader.read(frame).state).toBe("unknown");
	});

	it("a dialog waits only with the cursor on its selected option, and never under a bullet", () => {
		const rule = "─".repeat(80);
		for (const form of [QUESTION_FORM, SEVERAL_ANSWERS, PLAN, TRUST]) {
			for (const by of [0, 1, 2, 3]) {
				for (const { lines, row, col } of eachSelected(indented(form, by))) {
					for (let at = 0; at <= lines.length; at++) {
						for (const cursorCol of [0, 1, 2, 3, 4, 5, 6, 12]) {
							const read = (...above: string[]) =>
								claudeReader.read({
									...boxless([...above, ...lines], above.length + at),
									cursorCol,
								}).state;
							const isOn = at === row && cursorCol >= col;
							const name = `${by} in, ${row} selected, on ${at}, ${cursorCol} of\n${lines.join("\n")}`;
							if (isOn) expect(read(rule), name).toMatch(/waiting|menu/);
							else expect(read(rule), name).toMatch(/unknown|idle/);
							expect(read("● It asked:"), name).toBe("unknown");
						}
					}
					for (const far of [59, 60, 61, 200]) {
						const filler = Array.from({ length: far }, () => "  a line");
						const above = ["● It asked:", ...filler];
						const frame = boxless([...above, ...lines], above.length + row);
						const { state } = claudeReader.read({ ...frame, cursorCol: col });
						expect(state, `${by} in, ${far} rows below`).toBe("unknown");
					}
				}
			}
		}
	});

	it("the rule of a box that was left is no dialog's own", () => {
		for (const before of [0, 5, 20]) {
			const filler = Array.from({ length: before }, (_, i) => `  line ${i}`);
			const frame = afterExit([...filler, ...QUOTED[0][1]]);
			const cursorRow = frame.lines.length - 3;
			const { state } = claudeReader.read({
				...frame,
				cursorRow,
				cursorCol: 8,
			});
			expect(["exited", "unknown"], `${before} lines`).toContain(state);
		}
	});

	it("two or more spaces in and without a rule, only the cursor on its mark tells a dialog from a reply", () => {
		const quoted = QUOTED[0][1];
		for (let by = 0; by <= 2; by++) {
			const lines = indented(quoted, by);
			for (let col = 0; col <= 20; col++) {
				const frame = { ...boxless(lines, 1), cursorCol: col };
				expect(claudeReader.read(frame).state, `${by} further, ${col}`).toBe(
					col === 2 + by ? "waiting" : "unknown",
				);
				const more = boxless([...lines, "", "  Removed it."], 1);
				if (by > 0)
					expect(claudeReader.read({ ...more, cursorCol: col }).state).toBe(
						"unknown",
					);
				const { state } = claudeReader.read({
					...boxless(["● It asked:", ...lines], 2),
					cursorCol: col,
				});
				expect(state).toBe("unknown");
			}
		}
	});

	it("a dialog is no wait with the cursor on the empty line below it, under a rule or not", () => {
		const permission = [
			" Do you want to proceed?",
			" ❯ 1. Yes",
			"   2. Yes, and don’t ask again",
			"      in this folder",
			"   3. No",
		];
		const theme = [
			" Let's get started.",
			"",
			" Choose the text style that looks best with your terminal",
			"",
			" ❯   Auto (match terminal)",
			"     Dark mode",
		];
		const ruled = ["─".repeat(80)];
		for (const above of [[], ruled, ["❯ go", ...ruled], ...SHELL_LINES]) {
			for (const dialog of [permission, theme]) {
				const lines = [...above, ...dialog];
				const mark = lastRow(lines, /^ ❯/);
				const live = { ...boxless(lines, mark), cursorCol: 1 };
				expect(claudeReader.read(live).state, lines.join("\n")).toBe("waiting");
				for (const below of [0, 1]) {
					const frame = boxless(lines, lines.length + below);
					expect(claudeReader.read(frame), lines.join("\n")).toEqual({
						state: "unknown",
						rule: "none",
					});
				}
			}
		}
	});

	it("what Claude draws below a dialog without its rule does not make it a quotation", () => {
		const form = indented(QUESTION_FORM, 2).slice(2);
		const read = (...below: string[]) =>
			claudeReader.read({ ...boxless([...form, ...below], 2), cursorCol: 2 })
				.state;
		expect(read()).toBe("waiting");
		expect(read("─".repeat(80))).toBe("waiting");
		expect(read("", "✽ Crafting… (6s · ↓ 777 tokens)")).toBe("waiting");
		for (const below of [
			["─".repeat(80), "  ? for shortcuts"],
			["", "● Removed it."],
			["thanks"],
			[" thanks"],
		]) {
			expect(read(...below), below.join("\n")).toBe("unknown");
		}
	});

	it("the last option of a dialog that is cut off above it needs its hint right below", () => {
		for (const [mark, by] of [
			["❯", 0],
			[" ❯", 1],
			["  ❯", 2],
		] as const) {
			const pad = " ".repeat(by);
			const read = (...below: string[]) =>
				claudeReader.read({
					...boxless([`${mark} No, exit`, ...below], 0),
					cursorCol: by,
				}).state;
			expect(read("", `${pad}Enter to confirm · Esc to cancel`)).toBe("menu");
			expect(read("", `${pad} Enter to confirm · Esc to cancel`)).toBe(
				"unknown",
			);
			expect(read(`${pad}Removed it.`, `${pad}Esc to cancel`)).toBe("unknown");
			expect(read()).toBe("unknown");
			const description = `${pad}     Nothing is changed`;
			expect(read(description, "", `${pad}Esc to cancel`)).toBe("menu");
			expect(read(description)).toBe("unknown");
		}
	});

	it("an option that a resized terminal broke in two is still one option", () => {
		const rest = ["st ./... and the rest", " st ./... and the rest"];
		for (const by of [0, 1, 2, 3]) {
			for (const broken of rest) {
				const lines = [
					"─".repeat(80),
					...indented(
						[
							"Do you want to proceed?",
							"❯ 1. Yes, and don’t ask again for: go te",
						],
						by,
					),
					broken,
					...indented(["  2. No", "", "Esc to cancel"], by),
				];
				expect(claudeReader.read(boxless(lines, 2)).state, `${by} in`).toBe(
					"waiting",
				);
				// The same with the option below the broken line selected.
				const [mark, below] = [2, 4].map((row) => lines[row]);
				const moved = [...lines.slice(0, 5)];
				moved[2] = mark.replace("❯", " ");
				moved[4] = `${below.slice(0, by)}❯${below.slice(by + 1)}`;
				const frame = { ...boxless(moved, 4), cursorCol: by };
				expect(claudeReader.read(frame).state, `${by} in`).toBe("waiting");
			}
		}
	});

	it("an option that a resized terminal shifted does not end its list", () => {
		for (const by of [1, 2, 3]) {
			const pad = " ".repeat(by);
			const lines = [
				"─".repeat(80),
				`${pad}Do you want to proceed?`,
				`${pad}❯ 1. Yes`,
				`${pad} 2. Yes, and don’t ask again`,
				`${pad}  3. No`,
			];
			expect(claudeReader.read(boxless(lines, 2)).state, `${by} in`).toBe(
				"waiting",
			);
		}
	});

	it.each<[string, string[], number]>([
		[
			"a mark in the text of an option",
			[
				" 1. Fix the test",
				"      > go test",
				" 2. Run it",
				"",
				" Esc to cancel",
			],
			0,
		],
		["a prompt of two lines", [" ❯ fix the dialog", "   and the test"], 0],
		["a numbered one", [" ❯ 1. fix the dialog", "   and the test"], 0],
		[
			"a dialog with the cursor on an empty line above it",
			["", " Do you want to proceed?", " ❯ 1. Yes", "   2. No"],
			0,
		],
		[
			"a press-enter hint with the cursor on a prompt above it",
			[" ❯ claude", " Security notes:", "", " Press Enter to continue"],
			0,
		],
	])("%s is not a wait, under a rule or not", (_, lines, row) => {
		for (const above of [[], ["─".repeat(80)]]) {
			const frame = boxless([...above, ...lines], above.length + row);
			// Under a rule a prompt can also pass for an input box.
			expect(["unknown", "idle"]).toContain(claudeReader.read(frame).state);
		}
	});

	it("a press-enter hint one space in below a reply's bullet is not a wait", () => {
		const lines = ["● It asks:", " Press Enter to continue"];
		expect(claudeReader.read(boxless(lines, 2)).state).toBe("unknown");
	});

	it("a list with two marks is no dialog", () => {
		const lines = [
			" Do you want to proceed?",
			" ❯ 1. Yes",
			" ❯ 2. No",
			"",
			" Esc to cancel",
		];
		for (const row of [1, 2]) {
			expect(claudeReader.read(boxless(lines, row)).state).toBe("unknown");
		}
	});

	it("a blank screen is unknown", () => {
		expect(claudeReader.read(blank(80, 24))).toEqual({
			state: "unknown",
			rule: "none",
		});
	});
});
