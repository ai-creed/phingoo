import { describe, expect, it } from "vitest";
import {
	classifyReply,
	INTENT_RULES_VERSION,
} from "../../../../services/attention/intent/classify-reply";

const intent = (text: string) => classifyReply(text).intent;
const paragraphs = (...parts: string[]) => parts.join("\n\n");

describe("classifyReply", () => {
	it.each([
		["Which database should the migration target?", "waiting"],
		["I need your approval before I can continue.", "waiting"],
		["Migration complete. Would you like me to commit?", "ready"],
		["Tests passed. Let me know if you want changes.", "ready"],
	])("spec table: %s", (t, expected) => expect(intent(t)).toBe(expected));

	it("asks for missing information", () => {
		expect(
			intent("Please provide the API base URL so I can finish the client."),
		).toBe("waiting");
	});

	it("a blocker beats a completed subtask", () => {
		expect(
			intent(
				"The schema is done. I'm blocked on your choice of region before I can deploy.",
			),
		).toBe("waiting");
	});

	it("a rhetorical question is not a wait", () => {
		expect(
			intent("Why did it fail? The cache was stale. Fixed and all tests pass."),
		).toBe("ready");
	});

	it.each([
		['Done. The dialog now says "Which database?"'],
		["Done. The field says “I need your approval.” now."],
		["Done. The dialog now says 'Which database?' on start."],
		["Done. The prompt is now:\n\n```\nWhich database should I use?\n```"],
		["Done. The prompt is now:\n\n~~~text\nPlease provide a token.\n~~~"],
		["Done.\n\n> Which database should the migration target?"],
		["Done. The button reads `I need your approval` when empty."],
		["Done. The label is ``a ` b. I need your approval.`` now."],
	])("quoted, fenced and example questions do not trigger: %s", (t) =>
		expect(intent(t)).toBe("ready"),
	);

	it.each([
		"Done.\n“Which database should the migration target?\nPlease choose one.”",
		"Done. The dialog now says “Which\ndatabase should\nthe migration target?”",
		'Done. The dialog now says "Which\ndatabase should the migration target?"',
		"Done. The dialog now says 'Which\ndatabase should the migration target?' on start.",
		"Done. The dialog now says ‘Which\ndatabase should the migration target?’ on start.",
		"Done. The field now says “I need your\napproval before I can continue.”",
		'Done. It says "Which\nregion?" and then "Which store?"',
		'Done.\n- The wizard says "Which\n  region should I use?"\n- Tests pass.',
		"Done. The wizard now asks:\n- `a\n  b`\n- Which region?",
		"Done. The prompt is now:\n\n> Which database\nshould the migration target?",
		"Done.\n\n> I need your approval\nbefore I can continue.",
		"Done. The prompt now reads “**Which database should the migration target?**\nPlease choose one.”",
		"Done. The prompt now reads “(Optional) Which database should the migration target?\nPlease choose one.”",
		"Done. The prompt now reads “… which database should the migration target?\nPlease choose one.”",
		"Done. The prompt now reads “`main` is protected. Which branch should I use?\nPlease choose one.”",
		"Done. The prompt now reads “Which database should the migration target?\nPlease choose `eu` or `us`”",
		"Done. The prompt now reads “Please choose one.\n**Which database should the migration target?**”",
	])("a quotation goes on over a line break: %s", (t) =>
		expect(intent(t)).toBe("ready"),
	);

	it.each([
		"Done. The dialog says “Which\nregion.\nWhich store should I use?",
		'Done. The dialog says "Which region.\nWhich store should I use?',
		"Done. The dialog says “Which\n\nregion?”\n\nWhich store should I use?",
		"Done. The dialog says “Which\n\nregion?” Which store should I use?",
		'Done. The wizard now asks:\n- "Which\n  region?" Which store should I use?',
		"Done. Changes:\n- The ` key works.\n- Which store should I use?\n- The ` key is tested.",
		"Done.\n\n> The old text.\nWhich store should I use?",
		"Done.\n\n> The old text\n- Which store should I use?",
		"Done.\n\n> The old text\nWhich store should I use?",
		paragraphs(
			"Done. A “ was missing.",
			"Which store should I use?",
			"It says “ok” now.",
		),
		paragraphs(
			"Done. A “ was missing.",
			"```\na”\n```",
			"Which store should I use?",
		),
		paragraphs(
			"Done. A “ was missing.",
			"Which store should I use?",
			"```\na\n```",
			"The ” is there.",
		),
		paragraphs(
			"Done. I replaced `“` first.",
			"Which store should I use?",
			"Then I replaced `”`.",
		),
	])("a stray mark hides no question of its own: %s", (t) =>
		expect(intent(t)).toBe("waiting"),
	);

	// Nothing but the sense tells these from the two ends of a quotation.
	it.each([
		["It is from the '90s", "the users' data"],
		["It is from the ‘90s", "the users’ data"],
		["I let 'em through", "the hosts' disks"],
		["It waits 'til noon", "the users' data"],
		["The label reads 'Save", "the users' data"],
		['The "old pipe is gone', 'the 5" one'],
		['The "a key works', 'the b" key'],
		['The label reads "Save', 'the Load" one'],
		["The label reads “Save", "the 5” pipe"],
		['The label reads "Save', 'the "Load" one'],
		["A “ was missing", "the ” back"],
		["The first mark is **“** now", "the **”** too"],
		["The first mark is (“) now", "the (”) too"],
		["The first mark “ `a` is gone", "the `b` ” too"],
	])("marks that could be a pair leave a doubt: %s … %s", (first, second) => {
		for (const gap of ["\n", "\n\n", "\n- "]) {
			for (const request of [
				"I need your approval before I can",
				"Which store should I use? I will",
			]) {
				const between = `Done. ${first}.${gap}${request} move ${second}.`;
				expect(intent(between), between).toBe("unknown");
				const beside = `${between} I need your approval before I can go on.`;
				expect(intent(beside), beside).toBe("waiting");
			}
		}
	});

	it.each([
		["It is from the ’90s", "the users’ data"],
		["The label reads 'Can't connect!'", "the users' data"],
		["The label reads ‘Can’t connect!’", "the users’ data"],
		["It can't fail", "the users' data"],
		["It keeps the users' data", "the hosts' disks"],
		["It keeps the users’ data", "what they don’t need"],
		['I cut the 5" pipe', 'the 6" one'],
		['The first mark is "“"', 'the "”" too'],
		["The label reads “Save", "the ‘”’ too"],
	])("marks that are no pair hide no request: %s … %s", (first, second) => {
		for (const gap of ["\n", "\n\n"]) {
			const [done, moved] = [`Done. ${first}.${gap}`, `move ${second}.`];
			expect(
				intent(`${done}I need your approval before I can ${moved}`),
				JSON.stringify(gap),
			).toBe("waiting");
			expect(
				intent(`${done}Which store should I use? I will ${moved}`),
				JSON.stringify(gap),
			).not.toBe("ready");
		}
	});

	it("curly marks that are quoted themselves are no pair", () => {
		expect(
			intent(
				'Done. I replaced "“" first. I need your approval before I touch the "”" too.',
			),
		).toBe("waiting");
	});

	it.each([
		'Done. The field says "I need your\napproval" when empty.',
		"Done. The field says 'I need your\napproval' when empty.",
		'Done. Changes:\n- The "a key works.\n- Which store should I use?\n- The b" key too.',
		"Done. The prompt now reads “Which port should I use?\nPlease choose 1 or 2”.",
		paragraphs(
			"Done. The dialog now says “Pick a store.",
			"It can change later.",
			"Which database should the migration target?”",
		),
		paragraphs(
			"Done. The dialog now says “Pick one:\n- EU\n- US",
			"Which region should I use?”",
		),
	])("a quotation in doubt is left to the agent: %s", (t) =>
		expect(intent(t)).not.toBe("ready"),
	);

	it.each([1, 4, 20, 21, 22, 30])(
		"what a quotation over two lines asks is not asked at any length: %i sentences",
		(count) => {
			const filler = "The schema is ready. ".repeat(count);
			const asked = "Which database should the migration target?";
			for (const [open, close] of ['""', "“”", "''", "‘’"]) {
				const reply = `Done. The old prompt read ${open}… ${filler}\n${asked}${close}`;
				expect(intent(reply), open).toBe("ready");
			}
		},
	);

	describe("a quotation over a line break", () => {
		const NEEDS = "I need your approval before I can go on.";
		const ASKS = "Which database should it target?";
		const OPENINGS = [
			"The schema",
			"…the schema",
			"... the schema",
			"[…] the schema",
			" The schema",
			"3 schemas",
			"- The schema",
			"/plan",
			"$ npm test",
			"**The schema**",
			"(The schema)",
			"`plan`",
			"→ the schema",
		];
		const ENDINGS = [
			"",
			" ",
			" The default is Postgres",
			" The default is 42",
			" The default is `pg`",
			" The default is **set**.",
			" (the default)",
			" The rest is one of the databases",
		];

		it.each([
			["straight", '"', '"'],
			["curly", "“", "”"],
			["single", "'", "'"],
			["curly single", "‘", "’"],
		])(
			"asks nothing in %s marks, and hides nothing beside it",
			(_, open, close) => {
				const long = "is set. ".repeat(80);
				for (const opening of OPENINGS) {
					for (const ending of ENDINGS) {
						for (const gap of [" is set.\n", " is set.\n\n", `${long}\n`]) {
							const quoted = `${open}${opening}${gap}${NEEDS}${ending}${close}`;
							const at = `${opening}${gap.slice(-9)}…${ending}`;
							for (const reply of [
								`Done. It read ${quoted}`,
								`Done. It read ${quoted} until now.`,
							]) {
								expect(intent(reply), at).not.toBe("waiting");
							}
							for (const reply of [
								`Done. It read ${quoted} until now. ${ASKS}`,
								`${NEEDS} It read ${quoted} until now.`,
							]) {
								expect(intent(reply), at).toBe("waiting");
							}
						}
					}
				}
			},
		);
	});

	describe("a quotation longer than its marks are matched over loosely", () => {
		const LONG = "The report lists every file of the run. ".repeat(20);
		const ASKS = "Which database should it target?";
		const NEEDS = "I need your approval before I can go on.";
		const MARKS = [
			["straight", '"', '"'],
			["curly", "“", "”"],
			["single", "'", "'"],
			["curly single", "‘", "’"],
		] as const;
		const DIRECTED = MARKS.filter(([kind]) => kind.startsWith("curly"));
		const UNDIRECTED = MARKS.filter(([kind]) => !kind.startsWith("curly"));

		describe.each(MARKS)("in %s marks", (_, open, close) => {
			it.each([
				["ends a sentence", `${LONG}${ASKS}`],
				["ends a sentence in bold", `${LONG}**${ASKS}**`],
				["asks before its end", `${ASKS} ${LONG}It can change later.`],
				["goes on over a line break", `${LONG}\n${ASKS}`],
				["opens with code", `\`main\` is protected. ${LONG}${ASKS}`],
				["holds an apostrophe", `It can't be undone. ${LONG}${ASKS}`],
			])("is one where it %s", (_name, quoted) => {
				for (const reply of [
					`Done. The dialog now says ${open}${quoted}${close}`,
					`Done. The dialog now says ${open}${quoted}${close} on start.`,
					`Done. Changes:\n- The dialog now says ${open}${quoted}${close}\n- Tests pass.`,
				]) {
					expect(intent(reply)).toBe("ready");
				}
			});

			it("hides no request beside it", () => {
				const short = `${open}ok${close}`;
				for (const inner of [ASKS, `${NEEDS} The default is set`]) {
					const quoted = `${open}${LONG}${inner}${close}`;
					for (const reply of [
						`Done. It says ${quoted} now. Which store should I use?`,
						`Done. It says ${quoted} now. ${NEEDS} It said ${short} before.`,
						`Done. It said ${short} before. ${NEEDS} It says ${quoted} now.`,
						`${NEEDS} It says ${quoted}.`,
					]) {
						expect(intent(reply)).toBe("waiting");
					}
				}
			});

			it("is none without its other mark", () => {
				for (const reply of [
					`Done. The ${open}old text is gone. ${LONG}${ASKS}`,
					`Done. The old text${close} is gone. ${LONG}${ASKS}`,
					`Done. It says ${open}ok${close} and the ${open}old text is gone. ${LONG}${ASKS}`,
				]) {
					expect(intent(reply)).toBe("waiting");
				}
			});
		});

		describe.each([
			["straight", '"', '"', false],
			["curly", "“", "”", true],
			["single", "'", "'", false],
			["curly single", "‘", "’", true],
		] as const)("in %s marks of any length", (_, open, close, isDirected) => {
			/** Exactly `length` characters that hold a request. */
			const holding = (length: number, end: string) => {
				const rest = `${NEEDS}${end}`;
				const room = length - rest.length;
				const word = "schema".padEnd(6 + (room % 21), "s");
				const filler = "The schema is ready. ".repeat(Math.floor(room / 21));
				return `${filler.replace("schema", word)}${rest}`;
			};
			const FORMS = [
				(quotation: string) => `Done. The old prompt read ${quotation}`,
				(quotation: string) => `Done. The old prompt read ${quotation}.`,
				(quotation: string) =>
					`Done. Changes:\n- It read ${quotation}\n- It runs.`,
			];

			it.each([199, 200, 201, 202, 300, 400, 498, 499, 500, 501, 502, 503])(
				"none of %i characters asks for the agent",
				(length) => {
					for (const end of ["", " It is set then"]) {
						const inner = holding(length, end);
						expect(inner).toHaveLength(length);
						const quotation = `${open}${inner}${close}`;
						const sure = end === "" || isDirected;
						for (const reply of FORMS) {
							expect(intent(reply(quotation)), reply(`…${end}`)).toBe(
								sure ? "ready" : "unknown",
							);
						}
						for (const reply of [
							`Done. It read ${quotation} before. ${ASKS}`,
							`${NEEDS} It read ${quotation} before.`,
							`Done. Changes:\n- It read ${quotation} before. ${NEEDS}\n- It runs.`,
						]) {
							expect(intent(reply), end).toBe("waiting");
						}
					}
				},
			);
		});

		it.each(DIRECTED)(
			"need not end a sentence in %s marks",
			(_, open, close) => {
				for (const after of [".", " on start."]) {
					expect(
						intent(
							`Done. The dialog now says ${open}${LONG}${NEEDS} It can be set later${close}${after}`,
						),
					).toBe("ready");
				}
			},
		);

		it.each(UNDIRECTED)(
			"leaves a doubt in %s marks where it ends no sentence",
			(_, mark) => {
				for (const after of [".", " on start."]) {
					const reply = (inner: string) =>
						`Done. The dialog now says ${mark}${LONG}${inner}The default is set${mark}${after}`;
					expect(classifyReply(reply(`${NEEDS} `))).toEqual({
						intent: "unknown",
						rule: "intent.long-quote",
					});
					// Where nothing in it asks there is no doubt to raise.
					expect(intent(reply(""))).toBe("ready");
				}
			},
		);

		it.each([
			["'", "'"],
			["‘", "’"],
		])("leaves a doubt where %s…s%s may be a possessive", (open, close) => {
			const quoted = `${open}${LONG}${NEEDS} The default is Postgres${close}`;
			for (const after of [".", " disks."]) {
				expect(
					classifyReply(`Done. The dialog now says ${quoted}${after}`),
				).toEqual(DOUBT);
			}
		});

		const DOUBT = { intent: "unknown", rule: "intent.long-quote" };
		const near = LONG.slice(0, 120);
		/** A request between two marks. */
		const between = (first: string, second: string, filler = LONG) =>
			`Done. It was ${first}. ${filler}${NEEDS} ${filler}It is ${second}.`;

		const NO_SINGLE_PAIR: [string, string][] = [
			["the ’90s", "the users’ data"],
			["reads 'Can't connect!'", "the users' data"],
			["reads ‘Can’t connect!’", "the users’ data"],
			["the disk' now", "reads 'Save"],
			["reads 'Save", "the disk"],
		];
		const NO_PAIR: [string, string][] = [
			...NO_SINGLE_PAIR,
			['a 5" pipe', 'the 6" one'],
			['reads "Save"', 'the "Load'],
			["reads ”Save", "the Load“ one"],
			['The mark is "“"', 'the "”" too'],
		];
		// No different from a quotation in anything but its sense.
		const SINGLE_LIKE_A_PAIR: [string, string][] = [
			["the '90s", "the users' data"],
			["the ‘90s", "the users’ data"],
			["let 'em through", "the disk' now"],
			["wait 'til noon", "the disk' now"],
			["reads 'Save", "the users' data"],
			["reads ‘Save", "the users’ data"],
			["reads 'Save", "the 5'"],
		];
		const LIKE_A_PAIR: [string, string][] = [
			...SINGLE_LIKE_A_PAIR,
			['The "old pipe', 'the 5"'],
			["reads “Save", "the 5”"],
			["A “ was missing", "the ” back"],
			["The mark is **“** now", "the **”** too"],
			["The mark is (“) now", "the (”) too"],
			// The stray one may as well be the mark in the middle.
			['a "5" pipe', 'the 6" one'],
			['reads "Save', 'the "Load" one'],
			["reads “Save", "the “Load” one"],
		];

		it("a mark inside a word is no end of a quotation", () =>
			expect(intent(between('reads "Save or x"y', 'reads Load."'))).toBe(
				"ready",
			));

		it.each(NO_PAIR)(
			"strays that cannot be a pair hide nothing: %s … %s",
			(first, second) => expect(intent(between(first, second))).toBe("waiting"),
		);

		it.each(MARKS)("a stray beside a doubtful one in %s marks", (_, a, z) => {
			// Another line break than the marks' own, so none of them is sure.
			const doubtful = `${a} ${LONG}${NEEDS} It is set ${z}`;
			expect(classifyReply(`Done. It read ${doubtful} now.`)).toEqual(DOUBT);
			for (const stray of [`${a}old one`, `${a}old ${a}one${z}`])
				expect(
					classifyReply(`Done. It read ${doubtful} and the ${stray}.`),
				).toEqual(DOUBT);
		});

		it.each(MARKS)(
			"a request between a doubtful one in %s marks and the next is not lost",
			(_, a, z) => {
				for (const inner of [`${LONG}It is set. `, `${LONG}${ASKS} `])
					for (const next of ["ok", "ok. ", `${LONG}It runs. `])
						expect(
							intent(
								`Done. It read ${a}${inner}${z} before. ${NEEDS} It read ${a}${next}${z} too.`,
							),
							next,
						).not.toBe("ready");
			},
		);

		it.each([
			["'", "'"],
			["‘", "’"],
		])("%s…s%s beside a sure one leaves that one sure", (open, close) =>
			expect(
				intent(
					`Done. It asks ${open}${LONG}${ASKS}${close} and names ${open}Postgres${close}.`,
				),
			).toBe("ready"),
		);

		it.each(LIKE_A_PAIR)(
			"strays that look like a pair leave a doubt: %s … %s",
			(first, second) => {
				expect(classifyReply(between(first, second))).toEqual(DOUBT);
				for (const reply of [
					`${NEEDS} ${between(first, second)}`,
					`${between(first, second)} ${ASKS}`,
					`${between(first, second)}\n\n${ASKS}`,
				]) {
					expect(intent(reply)).toBe("waiting");
				}
			},
		);

		// Two double marks this near always count as a pair.
		it.each([
			...NO_SINGLE_PAIR.map((pair) => [...pair, "waiting"]),
			...SINGLE_LIKE_A_PAIR.map((pair) => [...pair, "unknown"]),
		])(
			"two single strays in a short paragraph: %s … %s is %s",
			(first, second, expected) => {
				const reply = between(first, second, near);
				expect(reply.length).toBeLessThan(500);
				expect(intent(reply)).toBe(expected);
			},
		);

		const OPENINGS = [
			"The schema",
			"…the schema",
			"… the schema",
			"... the schema",
			"[…] the schema",
			" The schema",
			"\nThe schema",
			"3 schemas",
			"- The schema",
			"— the schema",
			"/plan",
			"$ npm test",
			"# Plan",
			"<plan>",
			"✓ The schema",
			"**The schema**",
			"(The schema)",
			".env",
			"@plan",
			"`plan`",
			"? The schema",
			", the schema",
			"→ the schema",
			"✅ The schema",
			"«The schema»",
			"Til now it",
		];
		const ENDINGS = [
			"",
			" ",
			"\n",
			" The default is Postgres",
			" The default is Postgres.",
			" The default is Postgres. ",
			" The default is 42",
			" The default is 42 ",
			" The default is one of the databases",
			" The default is Postgres,",
			" The default is …",
			" The default is ...",
			" (the default is Postgres)",
			" The default is [",
			" The default is **Postgres**",
			" The default is `pg`",
			" The default is —",
			" The default is pg ✓",
			" The default is 5%",
			" The default is this:",
			" The default is pg_",
		];

		describe.each(MARKS)("in %s marks past the limit", (kind, open, close) => {
			const limit = kind.includes("single") ? 200 : 500;
			it.each(OPENINGS)("no ending gives its request away: %j", (opening) => {
				for (const ending of ENDINGS) {
					const rest = ` is ready. ${NEEDS}${ending}`;
					// Inline code is replaced before a quotation is measured.
					const measured = `${opening} ${rest}`.replace(/`\w+`/g, "` `").length;
					for (const length of [limit + 1, limit + 60]) {
						const filler = "y".repeat(length - measured);
						const quotation = `${open}${opening} ${filler}${rest}${close}`;
						const name = JSON.stringify([ending, length]);
						for (const reply of [
							`Done. It read ${quotation}`,
							`Done. It read ${quotation}.`,
							`Done. It read ${quotation} until now.`,
							`Done.\n\n${quotation}\n\nIt is gone.`,
							`Done. Changes:\n- It read ${quotation}\n- It runs.`,
						]) {
							expect(intent(reply), name).not.toBe("waiting");
						}
						for (const reply of [
							`Done. It read ${quotation} until now. ${ASKS}`,
							`${NEEDS} It read ${quotation} until now.`,
							`Done. Changes:\n- It read ${quotation}\n- ${NEEDS}`,
						]) {
							expect(intent(reply), name).toBe("waiting");
						}
					}
				}
			});

			it("a quotation inside it does not end it", () => {
				const words = `${LONG}${LONG}Done.`;
				for (const [i, inner] of ["schema", "**schema**", words].entries())
					for (const [k, text] of [
						`The ${open}${inner}${close} is set. ${LONG}${NEEDS}`,
						`${open}${inner}${close} is set. ${LONG}${NEEDS}`,
						`It runs. ${NEEDS} It is ${open}${inner}${close} now. ${LONG}It is set`,
						`${LONG}${NEEDS} It is ${open}${inner}${close}`,
						`${LONG}${NEEDS} It is ${open}${inner}${close} and ${open}x${close} now`,
					].entries()) {
						const reply = `Done. It read ${open}${text}${close} until now.`;
						expect(intent(reply), `${i}, ${k}`).not.toBe("waiting");
						expect(intent(`${reply} ${ASKS}`), `${i}, ${k}`).toBe("waiting");
					}
			});
		});
	});

	it("a closing question after 20,000 characters", () => {
		const filler = "The parser reads one token at a time. ".repeat(600);
		expect(filler.length).toBeGreaterThan(20_000);
		expect(intent(`${filler}\n\nWhich option do you prefer?`)).toBe("waiting");
	});

	it.each([
		"Would you like me to commit?",
		"All tests pass. Should I merge it?",
		"The parser reads one token at a time.",
		"The work is not finished yet.",
		"",
	])("abstains when the reply alone cannot decide: %s", (t) =>
		expect(intent(t)).toBe("unknown"),
	);

	it.each([
		"Quelle base de données dois-je utiliser ?",
		"どのデータベースを使いますか？",
		"Bạn muốn dùng cơ sở dữ liệu nào?",
		"Tôi đã sửa lỗi trong `session.ts`. All tests pass.",
		"Toi da sua xong loi trong session.ts, ban co muon commit khong?",
		"Toi da fix bug va update README, tat ca test deu pass.",
		"He terminado la migracion y todos los tests pasan.",
		"Ich habe die Datei geändert. Done.",
		"Ich habe den Fehler behoben und die Tests sind jetzt alle gruen. Done.",
		"Я исправил ошибку в session.ts. Done.",
	])("abstains on other languages: %s", (t) =>
		expect(intent(t)).toBe("unknown"),
	);

	it.each([
		paragraphs(
			"There are two ways:\n1. Keep the table.\n2. Drop the table.",
			"Which one?",
		),
		"Let me know which option you prefer.",
		"Let me know how you'd like to proceed.",
		"I'll wait for your confirmation before touching the schema.",
		"Do you want me to proceed?",
		"Should I continue?",
		"I updated the reader. Should we drop the old table?",
		"Done with the reader. Do you want Postgres or SQLite for the store?",
		"Which approach do you want?\n\n- Polling\n\n- Watching",
		"Can you confirm the target branch?",
		"The client is written (should the retries be capped, or do you want them unlimited?).",
		"Which region should the deploy use?\n\n```sh\ndeploy --region ???\n```",
		paragraphs(
			"The reader is done.",
			"Do you want the old table kept?",
			"Everything else is ready.",
		),
		"Once you approve the plan, I'll start on the reader.",
		"This needs your approval.",
		"Fixed the client. Tell me the region.",
		"Added the client. I need a token.",
		"The plan is written. Please review it before I start implementing.",
		"Added the plan. I'll start once you approve.",
		"Added the draft. Tell me when to continue.",
		"Added both variants. Reply with 1 or 2.",
		"The branch is ready. Confirm and I'll merge it.",
		"Fixed it. You need to log in before I can push.",
	])("waits on a required answer: %s", (t) =>
		expect(intent(t)).toBe("waiting"),
	);

	it.each([
		"Done. Let me know if you want changes.",
		"Fixed the parser. If you'd like, I can also add a benchmark.",
		"I added the retry. Want me to open a PR?",
		"No further action needed.",
		"Everything is ready for review.",
		"- Added the reader.\n- Added tests.\n\nNext steps: wire it into the tracker.",
		"## What changed?\n\nThe reader now skips blank lines. All tests pass.",
		"**Why did it fail?**\n\nThe cache was stale. Fixed.",
		"## Summary\n\n| Case | Result |\n| --- | --- |\n| why? | ok |\n\nAll checks pass.",
		"I fixed the leak in services/attention/screen/frame.ts",
		"Done (want me to push?).",
		"Done. If you see it again, please send me the log.",
	])("is ready after completed work: %s", (t) =>
		expect(intent(t)).toBe("ready"),
	);

	it.each([
		"The reader is done. Do you want me to proceed with the tracker?",
		"Done, but the tests fail.",
		"Not done yet.",
		"Fixed the parser, but two tests are still failing.",
		"I added the reader. I couldn't run the e2e suite.",
		"I added the reader. Now let me run the tests.",
		"The reader is almost done.",
		"Once the build is finished, the app restarts.",
		"I wrote the plan. Let me know if it looks good and I'll start.",
		"Done. Your call on whether to merge.",
		"Done. The config is:\n\n```\nkey: value",
		"Fixed the parser. Does this look right?",
		"Let me know if you want changes.",
		"If you'd like, I can also add a benchmark.",
		"The value is updated on every tick.",
		"What changed?",
		"See services/attention/types.ts",
		"The bug is fixed. You don't need your approval step any more.",
	])("abstains when unsure: %s", (t) => expect(intent(t)).toBe("unknown"));

	// A finished step while something else is still being worked on.
	it.each([
		"The lexer is committed; its check is running.",
		"The lexer is built and all tests pass. A second agent is now reading it.",
		"The lexer is done. The grammar is being written.",
		"The lexer is done. It's rebuilding the index.",
		"The lexer is done. Two helpers are still comparing the output.",
		"The lexer is committed and under review.",
		"The lexer is committed and under independent review.",
		"The lexer is done; the grammar is underway.",
		"The lexer is done. The rebuild goes on in the background.",
		"The lexer is done. The grammar is with another agent.",
		"The lexer is done, and the helper is now on the second pass.",
		"The lexer is done. It's on the last file.",
		"The lexer is done. The grammar comes next.",
		"The lexer is done. Next, the grammar moves over.",
		"The lexer is done; the grammar follows.",
		"The lexer is done. A rebuild has started.",
		"The lexer is done. No errors so far.",
		"The lexer is done. The last check will run at noon.",
		"The lexer is done. Next I rename the bindings.",
		"The lexer is done. That'll run tonight.",
		"The lexer is done. A helper is working on the grammar.",
		"The lexer is done. The grammar is with a second subagent.",
		"The lexer is done. Indexing the grammar now.",
		"The lexer is done; indexing the grammar.",
		"The lexer is done. Now indexing the grammar.",
		"Step 3 is complete. Calling the second agent.",
		"All tests pass. Indexing _the grammar_ files.",
		"The lexer is done. I started the index.",
		"The lexer is done, and I've just launched two helpers.",
		"The lexer is done. We dispatched the comparison.",
		"The lexer is done. I sent the grammar to a helper.",
		"The lexer is done. Started the index.",
		"The lexer is done. Kicked off a rebuild.",
		"The lexer is done. CI started.",
		"The lexer is done. The nightly build started a minute ago.",
		"The lexer is done, indexing the grammar now.",
		"The lexer is done — indexing the grammar now.",
		"The lexer is done. Quickly indexing the grammar.",
		"The lexer is done. The grammar is with the second checker.",
		"The lexer is done. The grammar is with a helper for a second look.",
		"The lexer is done. The grammar is with the checker: the rules come first.",
		"The lexer is done. The grammar is with the checker on the other machine.",
		"Step 3 is complete. Step 4 is with the checker to mend two names.",
		"The lexer is done and committed. The grammar is with the checker right now.",
		"The lexer is done. It is with the checker again.",
		"The lexer is done. It's with the checker at the moment.",
		"The lexer is done. It is with another checker today.",
		"The lexer is done; the grammar is back with a checker that knows the names.",
		"The lexer is done. The grammar is with the checker as we speak.",
		"The lexer is done. The grammar is with the checker - it has two names.",
		"The lexer is done. They're with the name-checkers this time.",
		"The lexer is done. The grammar is with the project's built-in checker.",
		// Also a place that sounds like somebody.
		"Added a test. It is with the other parser tests.",
		"The lexer is done. I asked a helper to index the grammar.",
		"The lexer is done. I handed the grammar over.",
		"The lexer is done. On to the grammar.",
	])("abstains while work goes on: %s", (t) =>
		expect(intent(t)).toBe("unknown"),
	);

	it.each([
		"Fixed the lexer's handling of blank lines.",
		"Added a setting for the heading. It's new.",
		"Renamed the binding. The code follows the style of its file.",
		"Fixed the string warning. That is everything.",
		"Added the getting started page.",
		"The job was hanging on a dead socket. Fixed and all tests pass.",
		"Fixed the lexer. All tests are passing.",
		"Fixed the lexer. The checks are now all passing again.",
		"Fixed the lexer. Everything is working as expected.",
		"Fixed the lexer. The change is on the feature branch.",
		"Added the flag. It's on the settings page.",
		"Added a test. It is with the other tests.",
		"Added a test. It is with the ones under `tests/`.",
		"Fixed the lexer. It works with the other parser.",
		"Fixed the lexer. It is faster with the new linter.",
		"Fixed the crash. The app started cleanly.",
		"Fixed the timer. The job is started by the clock.",
		"Fixed the lexer. Everything else is fine.",
		"Fixed the lexer. String handling is covered.",
		"Fixed the lexer. Existing tests pass.",
		"Fixed the lexer. Indexing is faster too.",
		"**Testing**\n\nFixed the lexer and all tests pass.",
		"Fixed the lexer. Testing: all checks pass.",
		"Fixed the lexer, including the grammar.",
		"Added the cache, keeping the old format.",
		"Fixed the crash. The sent mail folder opens.",
		"Added a chapter on getting started.",
	])("does not take other words for work that goes on: %s", (t) =>
		expect(intent(t)).toBe("ready"),
	);

	it.each([
		"I'm waiting for the second crawl.",
		"I'm still waiting on the other two crawlers.",
		"I'm waiting on the crawler before I count the pages.",
		"The map is drawn; I'm waiting for the helper's legend before I print it.",
		"I'm now waiting for the font to load on the mirror.",
		"Fixed the lexer. We're waiting on the nightly job.",
		// The noun names other work.
		"I'm waiting for the token refresh to finish.",
		"I'm waiting for the key generation job.",
		"I'm waiting for the key-generation job.",
		"I'm waiting for the secret scan.",
		"I'm waiting for the password tests.",
		"I'm waiting for the approval workflow to load.",
		"I'm waiting for the token's refresh.",
		"I'm waiting for the token to refresh.",
		"I'm waiting for the permissions to spread to the mirror.",
		"I'm waiting for the access to spread to the mirror.",
		"I'm waiting for the key and token rotation.",
		"I'm waiting for the key and `mirror` rotation.",
		"I'm waiting for the key- and token-rotation jobs.",
		"I'm waiting for the token and integration tests to finish.",
		"I'm waiting for the key and test run.",
		"I'm waiting for the key and test run to finish.",
		"I'm waiting for the password and installation.",
		"I'm waiting for input validation to run.",
		"I'm waiting for a crawl that needs access.",
		"I'm waiting for the crawl to get access.",
		// Somebody or something else answers.
		"I'm waiting for an answer from the build server.",
		"I'm waiting for an answer about the region from the build server.",
		"I'm waiting for a reply from the second agent.",
		"I'm waiting for approval from the security team.",
		"I'm waiting for approval of the plan by the security team.",
		"I'm waiting for the credentials from the vault job.",
		"I'm waiting for the helper's answer.",
		"I'm waiting for the server response.",
		"I'm waiting for the reviewer approval.",
		"I'm waiting for the QA sign-off.",
		"I'm waiting for the merge confirmation.",
		"I'm waiting for the user service to start.",
		"I'm waiting for a reply from the user service.",
		"I'm waiting for an answer on the region from the user service.",
		"I'm waiting for confirmation that the crawl ended.",
		// "You" is not who gives it.
		"I'm waiting for the crawl you asked for.",
		"I'm waiting for the crawl and need nothing from you.",
		"I'm waiting for the crawl, nothing is needed from you.",
		"I'm waiting for the crawl so there is no work from you in the way.",
		"I'm waiting on nothing from you.",
		"I'm waiting for the crawl and a reply from you is optional.",
		"I'm waiting for the export from your nightly job.",
		"I'm waiting for the file from the second agent.",
		// Somebody else gives it, however far behind the noun.
		"I'm waiting for approval from the reviewer to continue.",
		"I'm waiting for approval by Codex.",
		"I'm waiting for approval of the plan by another agent.",
		"I'm waiting for a decision on the two maps from the map server.",
		"I'm waiting for the decision of the reviewer agent.",
		"I'm waiting for the key from the reviewer.",
		"I'm waiting for the key needed from the reviewer.",
		"I'm waiting for approval by the user portal.",
		"I'm waiting for the token for the mirror from the vault server.",
		"I'm waiting for the second agent's reply.",
		"I'm waiting for the reviewer's key.",
		// The noun only names a piece of work, or does something itself.
		"I'm waiting for the approval bot.",
		"I'm waiting for the response stream to close.",
		"I'm waiting for the input file.",
		"I'm waiting for the final confirmation page to load.",
		"I'm waiting for the key to expire.",
		"I'm waiting for the access rights to propagate.",
		"I'm waiting for the user's browser tests.",
		"I'm waiting for confirmation that the crawl has finished.",
		"I'm waiting for the upload confirmation.",
		// What a person gives belongs to the next clause.
		"I'm waiting for the crawl, approval is in place.",
		"I'm waiting for the crawl but have access now.",
		"I'm waiting for the crawl and can answer questions.",
		"I'm waiting for the crawl with the new key.",
		"I'm waiting for the crawl, the file from you is in place.",
		"I'm waiting for the tests from you.",
		// Nothing says who owes it.
		"I'm waiting for the logo.",
	])("does not nag about a wait for other work: %s", (t) =>
		expect(intent(t)).toBe("unknown"),
	);

	it.each([
		"I'm waiting for you to pick a name.",
		"I'm still waiting on your answer.",
		"Fixed the client. I'm waiting for the signing key.",
		"We're waiting for a decision on the region.",
		"I'm now waiting for access to the bucket.",
		"I'm waiting for a reply from you.",
		"I'm waiting for two answers from you.",
		"I'm waiting for 2 answers from you.",
		"I'm waiting for the export file from you.",
		"I'm waiting for the list of regions from you before I can continue.",
		"I'm waiting for the file and the region from you.",
		"I'm waiting for a word from you to start the import.",
		"I'm waiting for the `regions.csv` file from you.",
		"I'm waiting for the production database credentials.",
		"I'm waiting for the `EXPORT` key (the staging one).",
		"I'm waiting for the key to the vault.",
		"I'm waiting for access to staging.",
		"I'm waiting for write access to `exports/`.",
		"I'm waiting for input.",
		"I'm waiting for a response.",
		"I'm waiting for user input.",
		"I'm waiting for further instructions.",
		"I'm waiting for feedback on the draft.",
		"I'm waiting for clarification on the region.",
		"I'm waiting for permissions on the bucket.",
		"I'm waiting for permission to drop the old table.",
		"I'm waiting for approvals.",
		"I'm waiting for approval of the plan.",
		"I'm waiting for the release approval.",
		"I'm waiting for the final deploy go-ahead.",
		"I'm waiting for the final go-ahead, then I start the import.",
		"I'm waiting for the user to choose a region.",
		"I'm waiting for the user's decision.",
		"I'm waiting on a reply from the user before I go on.",
		// Whatever follows a noun that only a person gives.
		"I'm waiting for confirmation that I can drop the old map.",
		"I'm waiting for a decision between the two maps.",
		"I'm waiting for a decision regarding the region.",
		"I'm waiting for an answer from your side before I continue.",
		"I'm waiting for approval from your end.",
		"I'm waiting for approval and won't start until then.",
		"I'm waiting for approval while the old map stays.",
		"I'm waiting for approval today.",
		"I'm waiting for approval here.",
		"I'm waiting for approval again.",
		"I'm waiting for this approval before I merge.",
		"I'm waiting for manual approval.",
		"I'm waiting for approval by the end of the day.",
		"I'm waiting for a go ahead tonight.",
		// Words in front of it.
		"I'm waiting for that approval.",
		"I'm waiting for the naming approval.",
		"I'm waiting for a clearer answer.",
		"I'm waiting for a short but clear answer.",
		"I'm waiting for an explicit, written approval.",
		"I'm waiting for one of the approvals.",
		"I'm waiting for the crawl and the approval.",
		// A topic that names somebody or something else.
		"I'm waiting for approval of the text written by the helper.",
		"I'm waiting for approval to drop the column from the old map.",
		"I'm waiting for a decision on the move from tabs to spaces.",
		"I'm waiting for a decision about the reviewer.",
		"I'm waiting for confirmation that the names are right.",
		"I'm waiting for confirmation that the renamed keys are fine.",
		"I'm waiting for confirmation that it's safe to proceed.",
		"I'm waiting for confirmation that it is okay to proceed.",
		"I'm waiting for confirmation that the old table is no longer needed.",
		"I'm waiting for confirmation that the flag is not needed before I delete it.",
		"I'm waiting for confirmation that it's approved.",
		"I'm waiting for confirmation that the old rows need to be deleted.",
		"I'm waiting for confirmation that the updated required fields are right.",
		"I'm waiting for approval by the user.",
		"I'm waiting for approval by a human.",
		// A key, whatever it is for and whatever comes next.
		"I'm waiting for the key today.",
		"I'm waiting for the server key.",
		"I'm waiting for the token you mentioned.",
		"I'm waiting for the key and won't start until then.",
		"I'm waiting for the key and then run the import.",
		"I'm waiting for the key to run the import.",
		"I'm waiting for the key to arrive.",
		"I'm waiting for access rights to the bucket.",
		"I'm waiting for the password from your side.",
		"I'm waiting for the password and the connection string.",
		"I'm waiting for the credentials and the connection details.",
		"I'm waiting for the API key and the installation number.",
		"I'm waiting for the token and the location of the bucket.",
		"I'm waiting for the password and connection string.",
		"I'm waiting for the API key and organization ID.",
		"I'm waiting for the token or installation number.",
		"I'm waiting for the password and connection string so I can start.",
		"I'm waiting for the credentials needed to run the migration.",
		"I'm waiting for the API key required to continue.",
		"I'm waiting for the key mentioned above.",
		// Anything that comes from the user.
		"I'm waiting for the file from you today.",
		"I'm waiting for the logo for the header from you.",
		"I'm waiting for the logo, the font and the colour from you.",
		"I'm waiting for the map and two answers from you.",
		"I'm waiting for the list of regions from your side.",
		"I'm waiting for the user's list of regions.",
		"I'm waiting for the user while the old map stays.",
		"I'm waiting for a human to approve the plan.",
	])("waits for what only a person can give: %s", (t) =>
		expect(intent(t)).toBe("waiting"),
	);

	it.each([
		"The spare fonts are in a second folder; say the word and I'll sort them.",
		"The legend has no colours. Say the word and I will paint it.",
		"The map would look better with a compass; say so and I'll draw one.",
		"Added the compass. Say so and I'll add one to the other map too.",
	])("does not nag with an offer that waits for a word: %s", (t) =>
		expect(intent(t)).toBe("unknown"),
	);

	it.each([
		"I have not started the import; say go and I'll run it.",
		'The plan is above. Say "go" and I\'ll write the first part.',
		"The legend is written. Do you approve it?",
		"I've added the legend. Do you approve the colours, or is one too dark?",
	])("waits on a go-ahead put in other words: %s", (t) =>
		expect(intent(t)).toBe("waiting"),
	);

	// Whether anything is needed often stands in the next sentence or block.
	it.each([
		"Fixed the import. What I need from you: nothing.",
		"Fixed the import. What I need from you is nothing more.",
		"Fixed the import. What I need from you: none.",
		"Fixed the import. What I need from you — nothing.",
		"Fixed the import. What I need from you right now: nothing.",
		"Fixed the import.\n\nWhat I need from you:\nNothing.",
		...["Nothing.", "No action needed.", "- Nothing, all done.", "N/A"].map(
			(said) =>
				paragraphs("Fixed the import.", "## What I need from you", said),
		),
		"Added the page. It lists what I need from you.",
		paragraphs(
			"The template now has three headings:",
			"- What I did\n- What I need from you\n- What comes next",
			"All tests pass.",
		),
		"Fixed the template, what I need from you is now its last heading.",
		"The import stopped. What I need from you: the export file.",
		paragraphs(
			"The import stopped.",
			"**What I need from you**",
			"Shake the tray by hand. The scale then shows the weight.",
		),
		paragraphs(
			"Fixed the import.",
			"## What I still need from you",
			"1. The weight of the crate.\n2. The colour of the lid.",
		),
	])("abstains on a heading about needs: %s", (t) =>
		expect(intent(t)).toBe("unknown"),
	);

	// Completed work followed by something that may still need the user.
	it.each([
		"The schema is done. To continue, I need the API key.",
		"The schema is done, but I need the API key.",
		"The schema is done. However, I need the production credentials.",
		"The refactor is done. I need permission to delete the old table.",
		"Fixed the client. Before the deploy, I will need a signing key.",
		"Fixed the client, although I still need access to the bucket.",
		"Added the job. What remains needs a service account.",
		"The schema is done. Deployment is blocked on the missing API key.",
		"The refactor is done. I'm waiting on the API key.",
		"Fixed the parser. The release is on hold for the license file.",
		"Fixed the parser. The last step is stuck behind a locked branch.",
		"Added the job. The rollout waits on the ops team.",
		"The refactor is done. Approval needed for the deletion.",
		"Fixed the client. Confirmation required before the rollout.",
		"Added the migration. The drop is pending sign-off.",
		"Added the migration. Running it requires a go-ahead.",
		"The reader is finished. The rest depends on your decision about retries.",
		"Fixed the client. The timeout value is your choice.",
		"Added the flag. The default is yours to pick.",
		"Added the flag. It is up to you whether it ships.",
		"The spec is written and committed. Please review it and let me know if you want any changes before we start the implementation plan.",
		"I've written the plan. Let me know if you approve.",
		"I've drafted the spec. Take a look and confirm the scope.",
		"I've drafted the spec. Have a look at it before anything else happens.",
		"All tests pass. I won't push until you say so.",
		"Added the branch. I will not merge until you have looked.",
		"Fixed it. Nothing ships until you sign off.",
		"Fixed it. I am leaving the tag for when you are happy.",
		"I've added the logging. Please reproduce the crash and send me the log.",
		"Added the probe. Run it once on your machine and paste the output.",
		"Added the probe. Restart the app, then send what it prints.",
		"Fixed the hook. You will have to rotate the token yourself.",
		"Updated the script. The secret is still missing from the vault.",
		"Updated the script. I could use a second opinion on the naming.",
		"Fixed the typo. Added a stub pending the real endpoint.",
		"Listed the options. A decision on storage is the next thing.",
		"Added the guard. Standing by.",
		"Added the guard. Say the word.",
		"Added the guard. Thoughts welcome.",
		"Added the guard. The key is all that stands in the way.",
		"Added the guard. I stopped before the destructive step.",
		"Added the guard. I did not delete anything yet.",
		"Added the guard. I have not pushed the branch.",
		"Added the guard. Two call sites remain.",
		"Added the guard. The tag is left for later.",
		"Added the guard. I have no access to the cluster.",
		"Added the guard. The signing certificate expired.",
		"Added the guard. The config lacks a port.",
		"Added the guard. The last switch has to be flipped by hand.",
		"Added the guard. An admin has to enable it.",
		"Added the guard. Ping me after the deploy.",
		"Added the guard. Happy to merge once CI is green.",
		"Added the guard. I am unsure which port is right.",
		"Added the guard. I assumed UTC; correct me if not.",
		"Added the guard. The only open item is the region.",
	])("is not ready while something may still ask or block: %s", (t) =>
		expect(intent(t)).not.toBe("ready"),
	);

	it.each([
		"The schema is done. To continue, I need the API key.",
		"The schema is done, but I need the API key.",
		"The schema is done. However, I need the production credentials.",
		"The refactor is done. I need permission to delete the old table.",
		"The refactor is done. I'm waiting on the API key.",
		"I've written the plan. Let me know if you approve.",
		"All tests pass. I won't push until you say so.",
	])("waits on the agent's own blocker: %s", (t) =>
		expect(intent(t)).toBe("waiting"),
	);

	// A question that further paragraphs push out of the last two.
	it.each([
		paragraphs(
			"I finished the reader.",
			"Which store should I use?",
			"Option A: SQLite, simple and local.",
			"Option B: Postgres, better for sharing.",
		),
		paragraphs(
			"Fixed the loader.",
			"Should I drop the old format?",
			"Keeping it costs a second parser.",
			"Dropping it breaks old files.",
		),
		paragraphs(
			"Added the cache.",
			"Do you want it on by default?",
			"On: faster starts.",
			"Off: no stale data.",
		),
		paragraphs(
			"## Which region should the deploy use?",
			"The first is close to the users.",
			"The second is cheaper.",
			"The rest is done.",
		),
		paragraphs(
			"**Keep the old flag?**",
			"It is still read in one place.",
			"All tests pass.",
		),
		paragraphs(
			"Do you remember the flaky test?",
			"Its cause was a shared temp folder.",
			"I fixed it and all tests pass.",
		),
		paragraphs("Is the table still used?", "Notes follow.", "All done."),
	])("is not ready after an earlier open question: %s", (t) =>
		expect(intent(t)).not.toBe("ready"),
	);

	it.each([
		"All tests pass. Would you like to commit these changes?",
		"Migration complete. Would you like to review the diff?",
		"Migration complete. Do you want a summary of the changes?",
		"All tasks are complete. What would you like to do next?",
		"Done. Do you need anything else?",
		"Fixed the parser. Would you like to see the tests?",
		"Added the reader. Do you want to open a PR?",
		"Added the reader. Would you like a walkthrough of the code?",
		"All checks pass. What should I do next?",
		"Implemented the flag. What's next?",
		"Refactor complete. Can I help with anything else, or is that all?",
		"Done. Is there anything else?",
		"All tests pass. Let me know what you'd like to tackle next.",
		"Fixed the bug. Let me know whether you want any tweaks.",
		"Fixed the bug. Let me know how it looks.",
		"Added the hook. Let me know what you think.",
		"Added the hook. Let me know if you have any questions.",
		"Added the hook. Let me know if you'd like a different name.",
		"Added the hook. Happy to adjust the wording.",
		"Added the hook. I can also write docs if you want.",
		"Fixed the bug. Let me know how this looks.",
		"Fixed the bug. Let me know how that works.",
		"Fixed the bug. Let me know how they look.",
		"Fixed the bug. Let me know if that works.",
		"Fixed the bug. Please let me know if you spot any issues.",
		"Fixed the bug. If you want a benchmark, I can add one.",
		"Fixed the bug. Let me know if anything looks off.",
		"Fixed the bug. Feel free to ask if you have any questions.",
		"The bug is fixed. The app no longer needs your approval for reads.",
		"Done. No approval is needed.",
		"Done. You don't need to do anything else.",
		"Done. Nothing is blocking the release.",
	])("stays ready past an optional remark or a need denied: %s", (t) =>
		expect(intent(t)).toBe("ready"),
	);

	// The words of a wait, told about the product or the past.
	it.each([
		"Added the badge. It shows when an agent is waiting for your input. All tests pass.",
		"Added the badge. It shows when an agent is blocked on your input. All tests pass.",
		"Added the banner. The screen now asks you to pick a folder. All tests pass.",
		"Fixed the form. The dialog says you need a longer password. All tests pass.",
		"Fixed the login form. It now says please provide a valid email.",
		"Added the hint. The footer shows that the agent needs your input.",
		"Added the column. Tasks blocked by your filter are grey.",
		"Added the state. The row turns amber once it is waiting for your approval.",
		"Added the label. Each card says when I need your approval.",
		"Added three states: working, waiting for your input, finished.",
		"Waiting for your input is now its own state. All tests pass.",
		"Added the tooltip. Blocked by your filter, tasks turn grey.",
		"Added the footer. I'm waiting for the build to finish.",
		"While waiting for your reply, I fixed the linter. All tests pass.",
		"I was blocked by a stale lock, but I removed it. All tests pass.",
		"The job was waiting on a dead socket. Fixed and all tests pass.",
		"I needed to update the mock. All tests pass.",
		"Added a confirm step to the delete button. All tests pass.",
		"Fixed the crash from a missing null check. All tests pass.",
	])("abstains on a description that sounds like a wait: %s", (t) =>
		expect(intent(t)).toBe("unknown"),
	);

	it.each([
		"All tests pass. Would you like any changes?",
		"All tests pass. Do you want any changes?",
		"All tests pass. Do you have any feedback?",
		"All tests pass. Do you need help with something else?",
		"All tests pass. Do you have any other questions?",
		"All tests pass. Do you want any tweaks?",
		"All tests pass. Do you need any help?",
		"All tests pass. Is there anything else you'd like me to do?",
	])("takes a plain offer or courtesy as optional: %s", (t) =>
		expect(intent(t)).toBe("ready"),
	);

	it.each([
		"All tests pass. What do you think?",
		"All tests pass. Are you happy with the wording?",
		"All tests pass. Do you want more detail?",
		"All tests pass. Do you want the docs updated too?",
		"All tests pass. Do you have any preference for the region?",
		"All tests pass. Do you want any changes before I merge?",
		"All tests pass. Would you like to review the diff before I merge?",
		"All tests pass. Want me to fix the remaining warnings?",
		"All tests pass. Do you want me to keep the old flag?",
	])("abstains between a courtesy and a decision: %s", (t) =>
		expect(intent(t)).toBe("unknown"),
	);

	it.each([
		"All tests pass. Do you want tabs or spaces?",
		"All tests pass. Where do you want the file?",
		"All tests pass. Do you have the staging key?",
		"All tests pass. Could you share the token?",
		"All tests pass. How should the old rows be handled?",
		"All tests pass. Which of these do you want me to use?",
	])("waits on a named choice or missing input after a completion: %s", (t) =>
		expect(intent(t)).toBe("waiting"),
	);

	// A courtesy that also holds the next step back.
	it.each([
		"Done. Let me know if this looks good so I can push.",
		"Done. Let me know what you think so I can continue.",
		"Done. Let me know if you'd like to proceed with the migration.",
		"Done. Happy to merge when CI is green.",
		"Done. Let me know how it looks so we can tag it.",
		"Done. Happy to push after the freeze.",
		"Done. I can open a PR when the build is green.",
		"Done. Feel free to ask before I continue.",
		"Done. Let me know if you'd like me to go ahead.",
		"Done. The rollout continues tomorrow.",
	])("abstains when a remark holds a step back: %s", (t) =>
		expect(intent(t)).toBe("unknown"),
	);

	it.each([
		"All tests pass. What else would you like me to do?",
		"All tests pass. What do you want me to tackle next?",
		"All tests pass. What should we work on next?",
		"All tests pass. What else can I do?",
	])("takes an open question about the next task as optional: %s", (t) =>
		expect(intent(t)).toBe("ready"),
	);

	// No completion is recognized here, so nothing says the work is finished.
	it.each([
		"Cleaned up the config and moved the helpers. Let me know what else you need.",
		"Cleaned up the config. Let me know what you need.",
		"Cleaned up the config. Let me know what comes next.",
		"Cleaned up the config. Let me know what you need from me.",
		"Cleaned up the config. Let me know what you'd like me to do now.",
		"The cache sits in front of the store. Tell me what else I can do.",
		"The parser reads one token at a time. What else do you need?",
		"The notes are in the README. What do you need?",
		"The notes are in the README. What comes next?",
		"The notes are in the README, so what else should I cover?",
		"Cleaned up the config and moved the helpers. What would you like me to do now?",
		"The build broke on the main branch. What would you like me to do now?",
		"Cleaned up the config. What should I do now?",
		"The notes are in the README. What do you want me to tackle now?",
		"The notes are in the README, so what can we work on now?",
		"The parser reads one token at a time. What shall I build now?",
	])("does not nag with an open follow-up: %s", (t) =>
		expect(intent(t)).toBe("unknown"),
	);

	it.each([
		"Cleaned up the config. How should I proceed?",
		"Cleaned up the config. Let me know how to proceed.",
		"Cleaned up the config. Let me know what else you need before I can deploy.",
		"Cleaned up the config. Let me know what else you need and which store to use.",
		"Cleaned up the config. Which store should I use, and what else do you need?",
		"Cleaned up the config. Let me know what you need the flag to do.",
		"Cleaned up the config. What comes next, the parser or the lexer?",
		"Cleaned up the config. What should I do now, keep the flag or drop it?",
		"Cleaned up the config. What should I do now, and which store should I use?",
	])("an open follow-up hides no other question: %s", (t) =>
		expect(intent(t)).toBe("waiting"),
	);

	it.each([
		"Fixed the layout. Let me know what should change.",
		"Fixed the layout. Let me know what to change.",
		"Fixed the layout. Tell me what to adjust.",
		"Fixed the layout. Please tell me what to change.",
		"Fixed the layout. Please let me know what should be improved.",
		"Fixed the layout. Let me know what I should tweak in the header.",
		"Fixed the layout. Let me know what should be different.",
		"Fixed the layout. Let me know what changes should be made.",
		"Fixed the layout. Please specify what you think should change.",
		"Cleaned up the layout. Let me know what to change.",
		"Cleaned up the layout. Let me know what you want changed.",
		"Cleaned up the layout. Let me know what you'd like me to change.",
	])("abstains when asked for feedback at large: %s", (t) =>
		expect(intent(t)).toBe("unknown"),
	);

	it.each([
		"Fixed the layout. Let me know which store to use.",
		"Fixed the layout. Let me know what to name it.",
		"Fixed the layout. Let me know what the timeout should be.",
		"Fixed the layout. Let me know what should happen to the old rows.",
		"Fixed the layout. Let me know what to change the timeout to.",
		"Fixed the layout. Let me know what to change `timeout` to.",
		"Fixed the layout. Let me know what to change, the name or the icon.",
		"Fixed the layout. Please specify what should change before I merge.",
		"Fixed the layout. Please tell me what you want changed before I merge.",
		"Fixed the layout. Let me know what should change before I merge.",
		"Fixed the layout. Let me know what should change and which store to use.",
		"Fixed the layout. Let me know what should change; I need your API key.",
	])("waits on a statement that names what is missing: %s", (t) =>
		expect(intent(t)).toBe("waiting"),
	);

	// Asked outright, and the reply above may hold the decision.
	const openNow = [
		"What would you like me to do now?",
		"What should I do now?",
		"What should I build now?",
		"What can we help with now?",
		"What do you want me to change now?",
		"What else should I do now?",
		"Let me know what you'd like me to do now.",
	];
	it.each(openNow)("abstains on what to do now: %s", (t) => {
		expect(intent(`All tests pass. ${t}`)).toBe("unknown");
		expect(
			intent(
				paragraphs(
					"All tests pass. There are two ways to handle the old rows:",
					"- migrate them\n- drop them",
					t,
				),
			),
		).toBe("unknown");
	});

	it.each([
		"All tests pass. Which task do you want me to pick up next?",
		"All tests pass. How would you like to proceed?",
		"All tests pass. What would you like to do?",
		"All tests pass. Where would you like to go from here?",
		"All tests pass. How should we continue?",
		"All tests pass. Which one should I start with?",
		"All tests pass. What should the next step be?",
		"All tests pass. When do you want to merge?",
		"All tests pass. Let me know when you want to merge.",
		"All tests pass. Let me know when you'd like to deploy.",
		"All tests pass. Let me know when you are ready to ship.",
		"All tests pass. Let me know what you want changed.",
		"All tests pass. Let me know how you'd like to proceed.",
		"All tests pass. Let me know which task to pick up next.",
		"All tests pass. Let me know whether that works or not.",
		"All tests pass. Let me know whether you want any docs or examples.",
		"All tests pass. Would you like a summary or a diff?",
		"All tests pass. Would you like tests or docs too?",
		"All tests pass. Are you happy with this or should I change it?",
		"All tests pass. Can you confirm the fix works?",
		"All tests pass. Let me know your thoughts on the plan.",
	])("abstains on a question that names no choice or input: %s", (t) =>
		expect(intent(t)).toBe("unknown"),
	);

	it.each([
		"Done. Any concerns about dropping the table?",
		"Done. Any comments on the plan?",
		"All tests pass. Any thoughts on the region?",
		"Done. Any feedback on the naming?",
		"Done. Do you have any concerns with the new default?",
		"Done. Any questions about the rollout?",
		"Done. Any changes to the schema?",
		"Done. Would you like me to commit the secrets?",
		"Done. Do you want a summary of the outage?",
	])("abstains when a courtesy names a topic: %s", (t) =>
		expect(intent(t)).toBe("unknown"),
	);

	const courtesies = [
		"Let me know if you want changes.",
		"Please let me know whether you want any tweaks or changes.",
		"Let me know if you'd like a different name.",
		"Let me know if you need anything else.",
		"Let me know if you would like a summary of the changes.",
		"Let me know if you'd like me to open a PR.",
		"Let me know if you want to review the diff.",
		"Let me know if you have any questions.",
		"Let me know if you have any other questions or concerns.",
		"Let me know if you have any questions or want any changes.",
		"Let me know if you run into any issues.",
		"Let me know if you notice anything odd.",
		"Let me know if this looks good.",
		"Let me know if that works for you.",
		"Let me know if anything looks off.",
		"Let me know if it happens again.",
		"Let me know how it looks.",
		"Let me know how you like it.",
		"Let me know what you think.",
		"Let me know your thoughts.",
		"Let me know what you'd like to tackle next.",
		"Let me know what else you want me to do.",
		"Happy to adjust the wording.",
		"I'm happy to make further changes.",
		"Glad to help with anything else.",
		"Feel free to ask if you have any questions.",
		"Feel free to reach out.",
		"If you'd like, I can also add a benchmark.",
		"If you want a benchmark, I can add one.",
		"I can also write docs if you want.",
		"I can open a pull request.",
		"If you see it again, please send me the log.",
		"If it happens again, let me know.",
		"No approval is needed.",
		"No further action is required from you.",
		"Nothing is blocking the release.",
		"Nothing else is needed.",
		"You don't need to do anything else.",
		"The app no longer needs your approval for reads.",
		"Would you like any changes?",
		"Do you want any tweaks or adjustments?",
		"Want a summary?",
		"Do you need help with something else?",
		"Would you like me to commit?",
		"Want me to push it?",
		"Do you want me to add more tests?",
		"Would you like to review the diff?",
		"Do you want to open a PR?",
		"Any questions?",
		"Any other concerns?",
		"Do you have any feedback?",
		"Are there any questions or comments?",
		"Anything else?",
		"Is there anything else you'd like me to do?",
		"Is there anything else I can help with?",
		"Do you need anything else, or is that all?",
		"Can I help with anything else?",
		"What's next?",
		"What would you like to do next?",
		"What else would you like me to do?",
	];
	it.each(courtesies)("a courtesy alone keeps a reply ready: %s", (t) =>
		expect(intent(`All tests pass. ${t}`)).toBe("ready"),
	);

	// Whatever is added to a courtesy makes it an ordinary sentence.
	describe.each([
		" so I can push",
		" before I merge",
		" once CI is green",
		" or keep it",
	])("a courtesy followed by%s", (added) => {
		it.each([...courtesies, ...openNow])("is not ready: %s", (t) => {
			const said = `All tests pass. ${t.slice(0, -1)}${added}${t.slice(-1)}`;
			expect(intent(said)).not.toBe("ready");
			// Nor when later prose could pass for an answer.
			expect(intent(`${said} The diff is small.`)).not.toBe("ready");
		});
	});

	it.each([
		"Done. A few questions.",
		"Done. Some feedback.",
		"Done. No approval is needed?",
		"Done. Let me know if you want it on, off.",
		"Done. Let me know if you want tabs/spaces.",
		"Done. Let me know if you want changes to `foo`.",
	])("does not stretch a courtesy: %s", (t) =>
		expect(intent(t)).toBe("unknown"),
	);

	// A harmless clause must not clear the clause beside it.
	it.each([
		"Fixed the client. The server log shows a missing API key; please add it to the vault.",
		"The code is done. The CLI prompts for a login, and you need to complete it.",
		"The code is done. The audit shows two deletes that need your approval.",
		"The code is done. The log shows an expired token; it has to be renewed.",
		"The code is done. The report lists one leftover, and it needs your eyes.",
		"The code is done. The check prints a warning until an admin grants access.",
		"Done. Let me know if you want changes; the deploy still needs a key.",
		"Done. Nothing is blocking the build, the deploy needs a key.",
		"Done. You don't need to rebuild, just restart the app.",
	])("judges every clause of a sentence: %s", (t) =>
		expect(intent(t)).not.toBe("ready"),
	);

	it.each([
		"The code is done. The deploy was blocked by a missing API key.",
		"The code is done. The push was blocked by branch protection.",
		"The code is done. I was waiting on the API key.",
		"While waiting for your decision on the region, I added the retry logic. All tests pass.",
		"The code is done. The release was held by the license check.",
		"The code is done. I had to stop at the login page.",
		"The code is done. We were stuck on the vendor's reply.",
		"While I waited for your answer on the name, I fixed the linter. All tests pass.",
	])("abstains on a past blocker that nothing resolves: %s", (t) =>
		expect(intent(t)).toBe("unknown"),
	);

	it.each([
		"Fixed the cache. Let me know if you want to keep the old API or drop it.",
		"Fixed the cache. If you want the drop to run, tell me which table to start with.",
		"Fixed the cache. Nothing is pending except your approval.",
		"Fixed the cache. Let me know if you'd like tabs or spaces.",
		"Fixed the cache. If you'd like a release, tell me which version to use.",
		"Fixed the cache. Nothing is blocking the release apart from the signing key.",
		"Fixed the cache. No changes are needed other than the sign-off.",
		"Fixed the cache. You don't need to do anything but add the key.",
		"Fixed the cache. The key is gone, but let me know if you want changes.",
		"Fixed everything except the tests that need credentials.",
	])("an alternative or exception ends an exemption: %s", (t) =>
		expect(intent(t)).not.toBe("ready"),
	);

	it.each([
		"Let me know whether you want the cache on or off by default.",
		"Let me know whether you want SQLite or Postgres.",
		"Fixed the cache. Let me know whether you want it in English or German.",
	])("waits on a choice put as a statement: %s", (t) =>
		expect(intent(t)).toBe("waiting"),
	);

	it.each([
		"Fixed. The app needs your approval only for writes now. All tests pass.",
		"Done. Would you like to deploy it?",
		"Done. Want me to commit, or wait?",
		"Added the retry. Do you want to keep the old helper?",
		"Fixed it. Users who wait for your sync will see it sooner.",
		"Fixed the bug. Let me know how the demo goes.",
		"Fixed the parser. Respond with an error when the id is unknown.",
		"If the upload fails, please send me the log.",
	])("does not nag when optionality is unclear: %s", (t) =>
		expect(intent(t)).not.toBe("waiting"),
	);

	it.each([
		"Done. The prompt is now:\n\n    Which database should I use?",
		"Done. The prompt is now:\n\n\tWhich database should I use?",
		"Done. The error reads:\n\n    I need your approval.\n    Please provide a token.",
		"Done. For example, the wizard asks: which database do you want?",
		"Done. E.g. which database do you want?",
		"Done. The wizard asks: should I overwrite the file?",
		"Done. For instance: do you want a backup?",
		paragraphs("Done. The wizard now asks:", "Which region do you want?"),
		"Done. The wizard now asks:\n- Which region do you want?\n- Which size do you want?",
		"Done. The wizard has new questions, for example:\n- Which region do you want?\n- Which size do you want?",
		paragraphs(
			"Done. The installer asks:",
			"- Which region do you want?",
			"- Which size do you want?",
		),
		"Done. The wizard now asks:\n- Which region do you want?\n  Defaults to EU.\n- Which size do you want?",
		"Done. The wizard now asks:\n1. Which region do you want?\n   The list is short.\n   It opens on click.\n2. Which size do you want?",
		"Done. The wizard now asks:\n- Which region do you want?\n\n    Defaults to EU.\n\n- Which size do you want?",
		"Done. The wizard now asks:\n- Which region do you want?\n  ```\n  eu\n  ```\n- Which size do you want?",
		"Done. Example:\n- Which region do you want?",
		"Done. Some examples:\n- Which region do you want?\n- Which size do you want?",
		"Done. Here are two examples:\n- Which region do you want?\n  Defaults to EU.\n- Which size do you want?",
		paragraphs("Done.", "**Examples:**", "Which region do you want?"),
		"Done. Example: which region do you want?",
		paragraphs(
			"Done. The dialog prompts:",
			"Which region do you want? Which size do you want?",
		),
		paragraphs("Done. For example:", "Should I overwrite the file?"),
	])("ignores indented code and introduced examples: %s", (t) =>
		expect(intent(t)).toBe("ready"),
	);

	it.each([
		paragraphs("Done. As the spec says:", "Which region do you want?"),
		"Done. The checklist asks:\n- Which region do you want?",
		"Done. The plan says: which region do you want?",
		"Done. The wizard now asks which region do you want?",
		paragraphs("Done. The wizard now asks:", "Please provide a token."),
		"Done. The wizard asks: please provide a token.",
		"Done. The wizard asks: overwrite the file? Which region do you want?",
		paragraphs(
			"Done. For example:",
			"The wizard has two steps. Which one do you want to drop?",
		),
		"Done:\n- The wizard asks:\n  - Which region do you want?\n- Which store do you want?",
		paragraphs(
			"Done. The installer asks two things:",
			"- Which region do you want?",
			"- Which size do you want?",
		),
		"Done. The wizard asks the user: which region do you want?",
		"Done. For example, which region do you want?",
		"Done. The wizard now asks:\n- Which region do you want?\nDefaults to EU.\n- Which size do you want?",
	])("abstains when an introduced question may be the agent's: %s", (t) =>
		expect(intent(t)).toBe("unknown"),
	);

	it.each([
		paragraphs(
			"Done. The wizard now asks:\n- Which region?\n- Which size?",
			"Which store do you want?",
		),
		paragraphs(
			"Done. The wizard now asks:",
			"Which region?",
			"Which store do you want?",
		),
		paragraphs(
			"Done. The wizard now asks:",
			"Which region? I need your answer before I can deploy.",
		),
		paragraphs("One question is left:", "Which store do you want?"),
		"Done. The wizard now asks:\n- Which region?\n\n```\neu\n```\n\nWhich store do you want?",
		"Done. The wizard now asks:\n- Which region?\nI need your API key before I can deploy.",
	])("an introduction covers no more than what it opens: %s", (t) =>
		expect(intent(t)).toBe("waiting"),
	);

	const removedBlocks = {
		"a fence": "```ts\nclassify(x)\n```",
		"a tilde fence": "~~~\nerror: no key\n~~~",
		"a quote": "> Which one?\n> Pick any.",
		"a table": "| a | b |\n| --- | --- |\n| 1 | 2 |",
		"indented code": "    classify(x)\n    classify(y)",
	};
	describe.each(Object.entries(removedBlocks))(
		"%s after an introduction uses it up",
		(_name, block) => {
			it.each([
				["For example:", "Which name do you prefer?"],
				["The log shows:", "I need your API key before I can continue."],
				["The wizard now asks:", "Can you send me the token?"],
				["Example:", "Do you want tabs or spaces?"],
			])("%s … %s", (intro, ask) => {
				const said = `All tests pass. ${intro}`;
				expect(intent(paragraphs(said, block, ask))).toBe("waiting");
				expect(intent(`${said}\n\n${block}\n${ask}`)).toBe("waiting");
				expect(intent(paragraphs(said, block, "It runs."))).toBe("ready");
			});
		},
	);

	it.each([
		"All tests pass. The migration script prompts for a region: which one should I pick?",
		"All tests pass. The app asks for a token: can you send me one?",
		"All tests pass. The wizard asks for a name: what should I call it?",
		"All tests pass. The CLI prompts about the region: do you want EU or US?",
		"All tests pass. The setup asks for two keys: could you share them?",
		"All tests pass. The log shows errors: which one should I fix?",
	])("a colon after more than the verb introduces nothing: %s", (t) =>
		expect(intent(t)).toBe("waiting"),
	);

	describe.each([
		"The wizard now asks on first run:",
		"The CLI prompts once at start:",
		"The app asks the user before saving:",
		"The setup asks twice:",
		"The form asks, before it closes:",
	])("words between the verb and the colon leave a doubt: %s", (intro) => {
		it.each([
			`${intro} which region do you want?`,
			`${intro}\n\nWhich region do you want?`,
			`${intro}\n- Which region do you want?\n- Which size do you want?`,
			`${intro}\n\n1. Which region do you want?\n2. Which size do you want?`,
		])("%s", (t) => expect(intent(`Done. ${t}`)).toBe("unknown"));

		it("covers no more than what it opens", () => {
			const said = `Done. ${intro}\n\n- Which region?`;
			expect(intent(paragraphs(said, "Which store do you want?"))).toBe(
				"waiting",
			);
		});
	});

	it.each([
		"Done. The wizard asks on first run, and I need your token: paste it here.",
		"All tests pass. I changed the prompts in the wizard: which wording do you prefer?",
	])("keeps the agent's own words before a colon: %s", (t) =>
		expect(intent(t)).toBe("waiting"),
	);

	it.each([
		["straight quotes", '"Which region?"'],
		["curly quotes", "“Which region?”"],
		["single quotes", "'Which region?'"],
		["inline code", "`Which region?`"],
		["two quotes", '"Which region?" and "Which size?"'],
	])("%s after an introduction use it up", (_name, quote) => {
		for (const intro of [
			"The dialog now asks: ",
			"The `setup` dialog now asks: ",
			"The dialog now asks:\n",
			"The dialog now asks:\n\n",
			"For example: ",
			"E.g. ",
		]) {
			const said = `Done. ${intro}${quote}`;
			expect(intent(said)).toBe("ready");
			expect(intent(`${said} Which store should I use?`)).toBe("waiting");
			expect(intent(`${said}\nWhich store should I use?`)).toBe("waiting");
			expect(intent(`${said} Should I merge it?`)).toBe("unknown");
			expect(intent(`${said} Let me know if you want changes.`)).toBe("ready");
			expect(intent(`${said} It runs.`)).toBe("ready");
		}
	});

	it.each([
		'Done. The log shows: "no key" I need your API key before I can continue.',
		'Done. The spec says: "Which region?" Which store should I use?',
		'Done. The dialog now asks on first run: "Which region?" Which store should I use?',
		'Done. The dialog now asks: "Which region?" — which store should I use?',
		'Done:\n- The dialog now asks: "Which region?" Which store should I use?',
		'Done. The dialog now asks: "Which region?" The wizard asks: "Which size?" Which store should I use?',
	])("judges what follows an introduced quote on its own: %s", (t) =>
		expect(intent(t)).toBe("waiting"),
	);

	it.each([
		['Done. The wizard asks: "EU" or "US"?', "ready"],
		['Done. The wizard asks: "EU" or US?', "ready"],
		["Done. The wizard asks: v2 or v3?", "ready"],
		['Done. The dialog now asks: "Which region?" and saves it.', "ready"],
		["Done. The build shows: `exit 1` and fails.", "unknown"],
		[
			"Done. The log shows: 3 errors remain, which one should I fix?",
			"unknown",
		],
	])("does not cut a sentence that goes on: %s", (t, expected) =>
		expect(intent(t)).toBe(expected),
	);

	it.each([
		"All tests pass. Some names are inconsistent, for example:\n\n- `getUser`: which name do you prefer?",
		"All tests pass. Some names are inconsistent, for example:\n\n- `getUser` - which name do you prefer?",
		"All tests pass. Some names are inconsistent, for example:\n\n- `getUser`: I need your decision on the name.",
		'Done. The wizard now asks:\n- "Which region?"\n- "Which size?" Which store should I use?',
		'Done. The wizard now asks:\n- "Which region?" Which store should I use?\n- Which size do you want?',
		'Done. The wizard now asks:\n1. "Which region?"\n   Which store should I use?\n2. "Which size?"',
		paragraphs(
			"Done. The wizard now asks:",
			'- "Which region?"',
			"  Which store should I use?",
			'- "Which size?"',
		),
		'Done. The wizard now asks:\n- "Which region?" is shown first. Which store should I use?',
		'Done. The wizard now asks:\n- "EU" or US? Which store should I use?',
		'Done. The wizard now asks:\n- "Which region?" I need your API key before I can deploy.',
		'Done. The spec says:\n- "Which region?" Which store should I use?',
		'Done. The wizard now asks:\n- "Which region?"\nI need your API key before I can deploy.',
	])("a quote uses up the cover of its list item: %s", (t) =>
		expect(intent(t)).toBe("waiting"),
	);

	it.each([
		'Done. The wizard now asks:\n- "Region?"\n- Which size do you want?',
		'Done. The wizard now asks:\n- "Region?" It opens first.\n- Which size do you want?',
		'Done. The wizard now asks:\n- "Region?" is shown first.\n- Which size do you want?',
		'Done. The wizard now asks:\n- "EU" or US?\n- `S` or `M`?\n- Which store do you want?',
		'Done. The wizard now asks:\n- "Region?"\n  ```\n  eu\n  ```\n- Which size do you want?',
		paragraphs(
			"Done. For example:",
			"- `Region?`",
			"  It opens first.",
			"- Which size do you want?",
		),
	])("the next list item is covered again: %s", (t) =>
		expect(intent(t)).toBe("ready"),
	);

	it.each([
		'Done. The wizard now asks:\n\n1. "Which region?"\n2. "Which size?"\nWhich one should come first?',
		"Done. The wizard now asks:\n- Which region?\n- `Which size?`\nShould I drop one?",
		'Done. For example:\n- "Which region?" and "Which size?"\nWhich one do you want first?',
		'Done. The wizard now asks:\n- "Which region?"\n  "Which size?"\nWhich one should come first?',
		'Done. The wizard now asks:\n- "Which size?"\nIt runs. Which one should come first?',
		'Done. The wizard now asks:\n- "Which size?" It is new.\nWhich one should come first?',
		'Done. The wizard now asks:\n- "Which size?" (optional)\nWhich one should come first?',
		'Done. The wizard now asks:\n- "Which region?"\nDefaults to EU.\n- Which size do you want?',
		'Done. The wizard now asks:\n- "Which region?"\nWant me to commit?',
		'Done. The wizard now asks:\n- "Which region?"\nThe app asks: "Which size?" Which one should come first?',
	])("abstains on a flush line under a quoted list item: %s", (t) =>
		expect(intent(t)).toBe("unknown"),
	);

	it.each([
		['The wizard now asks:\n- "Which region?"\nAll tests pass.', "ready"],
		['The wizard now asks:\n- "Which region?" All tests pass.', "ready"],
		["The log shows:\n- `unit`: passed\n- `e2e`: crashed", "unknown"],
		["The log shows:\n- `unit` passed\n- `e2e` crashed", "unknown"],
		["Done. The log shows:\n- `exit 0` Want me to commit?", "unknown"],
		["Done. The log shows:\n- `a` What broke?\nThe cache.", "unknown"],
		["Done. For example:\n- `a` Let me know if you want changes.", "unknown"],
		["Done. For example:\n- `a`\nLet me know if you want changes.", "unknown"],
	])("text behind a quoted list item settles no doubt: %s", (t, expected) =>
		expect(intent(t)).toBe(expected),
	);

	it("joins a flush line to a quoted item that nothing introduced", () => {
		expect(
			intent("Done. Touched files:\n- `a.ts`\nWhich one should I pick?"),
		).toBe("unknown");
	});

	it("asks in a paragraph that belongs to a list item", () => {
		expect(
			intent("Done so far:\n- The reader.\n\n    Which store should it use?"),
		).toBe("waiting");
	});

	it.each([
		"- The reader is done.\n\n    Which store should it use?",
		"Done. Which store should I use, e.g. SQLite?",
		"Which store, for example SQLite, do you want?",
	])("still asks inside a list or beside an example: %s", (t) =>
		expect(intent(t)).toBe("waiting"),
	);

	it("names rules without quoting the reply", () => {
		for (const text of [
			"Which zebra?",
			"Zebra fixed.",
			"I need your zebra approval.",
			"The zebra is here.",
		]) {
			expect(classifyReply(text).rule).toMatch(/^intent\.[a-z-]+$/);
			expect(classifyReply(text).rule).not.toContain("zebra");
		}
		expect(INTENT_RULES_VERSION).toBe(9);
	});

	it.each([
		["words", "", "the fix is done and it was not the one ", ""],
		["spaces", "Done.", " ", "x"],
		["dots", "Done ", ".", "x"],
		["unbroken", "Done ", "a", ""],
		["quotes", "Done ", "“\"'([`", ""],
		["ticks", "Done ", "` `` ", ""],
		["open quotes", "Done ", '“a\n\n"b\nc ', ""],
		["opening curly marks", "Done ", "“a ", ""],
		["opening curly single marks", "Done ", "‘a ", ""],
		["opening straight marks", "Done ", '"a ', ""],
		["opening single marks", "Done ", "'a ", ""],
		["one curly quotation", "Done “a", " b", "”"],
		["one straight quotation", 'Done "a', " b", '" c?'],
		["pairs over the limit", "Done ", `"${"a ".repeat(300)}b" `, ""],
		["nested quotations", "Done. ", "“ a ", " ”".repeat(10)],
		["a quotation that nests", 'Done. " a', ' "b" c', '" I need a key.'],
		["quoted paragraphs", "Done ", "“a\n\nb”\n\n", ""],
		["wrapped quotes in items", "Done.\n", '- "a\nb" `c\n', ""],
		["lines", "", "- Fixed it\n> no\n\n", ""],
		["questions", "", "Why? Because. ", ""],
		["waiting", "", "I am waiting ", ""],
		["waits for a thing", "", "I'm waiting for the big red ", ""],
		["waits in clauses", "", "I'm waiting for the key of a lock, ", ""],
		["a wait for one long word", "I'm waiting for the ", "a", " key"],
		["a wait with many spaces", "I'm waiting for the", " ", "key"],
		["a wait with commas", "I'm waiting for ", "the red, ", "key"],
		["waits with a topic", "", "I'm waiting for approval of the plan ", ""],
		["waits for a sender", "", "I'm waiting for an answer on it by ", ""],
		["waits for an event", "", "I'm waiting for confirmation that the ", ""],
		["waits with a key", "", "I'm waiting for the key and the ", ""],
		["work with somebody", "Done. ", "it is with the old ", ""],
		["work with one long word", "Done. It is with the ", "a", "er"],
		["work in clauses", "Done. ", "indexing it; I started ", ""],
		["concerns", "", "it was needed and you said so, ", ""],
		["clauses", "Fixed ", ", but", ""],
		["indented", "", "\n\n    code?", ""],
		["introduced quotes", "Done. ", 'The app asks: "a" ', ""],
		["quotes behind colons", "Done ", ': "a" ', ""],
		["quotes that go on", "Done ", 'it asks: "a" or ', "?"],
		["verbs before a colon", "Done ", "it asks on start and prompts ", ":"],
		["quoted items", "Done. The app asks:\n", '- "a" It runs.\n', ""],
		["flush lines", "Done. The app asks:\n", '- "a"\n"b"\nWhich one\n', ""],
	])(
		"stays linear up to a 1 MB reply: %s",
		(_name, head, unit, tail) => {
			const time = (size: number) => {
				const text = head + unit.repeat(size / unit.length) + tail;
				const run = () => {
					const started = performance.now();
					classifyReply(text);
					return performance.now() - started;
				};
				return Math.min(run(), run());
			};
			// Four times the input: linear costs about 4 times as much, quadratic
			// 16. A ratio holds on a loaded machine where a fixed limit does not.
			// A load spike can still land on one size, so measure both again: a
			// quadratic pattern fails every attempt.
			let ratio = Number.POSITIVE_INFINITY;
			for (let attempt = 0; attempt < 5 && ratio >= 8; attempt++) {
				const small = time(250_000);
				ratio = time(1_000_000) / Math.max(small, 10);
			}
			expect(ratio).toBeLessThan(8);
		},
		120_000,
	);
});
