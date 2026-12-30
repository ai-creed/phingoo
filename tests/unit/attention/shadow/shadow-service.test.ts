import { appendFileSync, readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toLiveState } from "../../../../services/attention/shadow/candidate-mapping";
import { AttentionShadowService } from "../../../../services/attention/shadow/shadow-service";
import type {
	AttentionProvider,
	ScreenFrame,
} from "../../../../services/attention/types";
import type { AttentionLogEvent } from "../../../../services/diagnostics/agent-attention-logger";
import { importsOf, ROOT } from "../../helpers/source-scan";
import {
	APPROVAL,
	below,
	BLANK,
	EXITED,
	IDLE,
	PICKER,
	PROVIDERS,
	TRUST,
	WORKING,
} from "../tracker-harness";
import {
	drawing,
	drawingBelow,
	IDS,
	RESUME,
	type Shadow,
	shadow,
	T1,
	T2,
	WORKTREE,
} from "./shadow-harness";
import { reads } from "./pending-reads";

vi.mock(
	"../../../../services/attention/conversation/read-turn-reply",
	async (original) => {
		const real =
			await original<
				typeof import("../../../../services/attention/conversation/read-turn-reply")
			>();
		const { counted } = await import("./pending-reads");
		return {
			readTurnReply: counted(real.readTurnReply),
			findStatusCall: counted(real.findStatusCall),
		};
	},
);

const DONE = "Tests passed.";
const QUESTION = "Which database should the migration target?";

afterEach(() => vi.restoreAllMocks());

/** A published Claude terminal, its conversation bound unless told not to be. */
async function running(
	o: { bound?: boolean; random?: () => number } = {},
): Promise<Shadow> {
	const h = shadow({ random: o.random });
	h.open();
	h.publish();
	if (o.bound !== false) h.register();
	await h.advance(500);
	return h;
}

/** One turn, from its prompt to the composer and the reply's reading. */
async function turn(h: Shadow, reply = DONE, id = T1) {
	await h.show(WORKING.claude, id);
	const prompt = h.claude.prompt();
	h.claude.reply(prompt, reply);
	await h.show(IDLE.claude, id);
	return h.latest(id);
}

/** A turn at work, whose transcript holds a status call. */
async function working(
	state = "waiting",
	o: Parameters<typeof running>[0] = {},
) {
	const h = await running(o);
	await h.show(WORKING.claude);
	const prompt = h.claude.prompt();
	h.claude.call(prompt, state);
	return { h, prompt };
}

/** A turn on screen only, for a transcript already written. */
async function turn2(h: Shadow, id = T1) {
	await h.show(WORKING.claude, id);
	await h.show(IDLE.claude, id);
	return h.latest(id);
}

const OTHER_ID = "99999999-9999-4999-8999-999999999999";
const UNBOUND = { state: "unknown", rule: "reply.unbound" };
const ambiguous = (reason: string) => ({ kind: "ambiguous", reason });

describe("AttentionShadowService terminals", () => {
	it("tracks a terminal from the published provider", async () => {
		const h = await running({ bound: false });
		await h.show(WORKING.claude);
		expect(h.latest()).toMatchObject({
			type: "candidate",
			terminalSessionId: T1,
			worktreeId: WORKTREE,
			provider: "claude",
			state: "working",
			generation: 1,
			turn: 1,
		});
	});

	it("samples a screen that was there before the publication", async () => {
		const h = shadow();
		const mirror = h.open();
		mirror.resize(APPROVAL.claude.cols, APPROVAL.claude.rows);
		mirror.write(drawing(APPROVAL.claude));
		await h.advance(100);
		h.publish();
		await h.advance(1_000);
		expect(h.latest()).toMatchObject({ state: "explicit-waiting" });
	});

	it("ignores shells, cursor and antigravity", async () => {
		const h = shadow();
		h.open();
		for (const [provider, agentDetected] of [
			[null, false],
			["claude", false],
			["cursor", true],
			["antigravity", true],
		] as const) {
			h.publish(T1, provider, { agentDetected });
			await h.show(WORKING.claude);
		}
		h.service.noteActivity("never-seen");
		expect(h.records).toEqual([]);
		expect(h.clock.pendingTimers()).toBe(0);
	});

	it("looks at a terminal without a tracker only while it prints", async () => {
		const ENDS: [string, (h: Shadow) => void][] = [
			["nothing", () => {}],
			["a publication", (h) => h.publish()],
			["the terminal's end", (h) => h.exit()],
			["the shadow's end", (h) => h.service.dispose()],
		];
		for (const [name, end] of ENDS) {
			for (const wait of [0, 50, 100]) {
				const h = shadow();
				h.open();
				await h.advance(1_000);
				expect(h.clock.pendingTimers()).toBe(0);
				const read = vi.spyOn(h.source, "getMirror");
				for (let i = 0; i < 100; i++) h.write(T1, `row ${i}\r\n`);
				expect(h.clock.pendingTimers()).toBe(1);
				expect(read).not.toHaveBeenCalled();
				h.clock.advanceTo(h.clock.now() + wait);
				end(h);
				if (name !== "nothing") expect(h.clock.pendingTimers()).toBe(0);
				await h.advance(2_000);
				expect(h.clock.pendingTimers(), name).toBe(0);
				expect(h.records, name).toEqual([]);
				if (name === "nothing") {
					// One look: to wait for the parser, to read and to mark.
					expect(read.mock.calls.length).toBeLessThan(10);
				}
			}
		}
	});

	it("looks again for output that came while the last was parsed", async () => {
		const h = await running({ bound: false });
		h.open(T2);
		let parsed = () => {};
		h.mirrors.get(T2)!.drained = () =>
			new Promise<void>((resolve) => {
				parsed = resolve;
			});
		h.service.noteActivity(T2);
		h.clock.advanceTo(h.clock.now() + 100);
		h.service.noteActivity(T2);
		expect(h.clock.pendingTimers()).toBe(1);
		parsed();
	});

	it("republishing one terminal keeps one tracker; two terminals get two", async () => {
		const h = await running();
		await h.show(WORKING.claude);
		h.publish();
		h.publish();
		await h.advance(1_000);
		expect(h.candidates()).toHaveLength(1);
		h.open(T2);
		h.publish(T2);
		await h.show(APPROVAL.claude, T2);
		expect(h.latest(T2)).toMatchObject({ state: "explicit-waiting" });
		expect(h.candidates()).toHaveLength(1);
		h.publish();
		await turn(h);
		expect(h.latest()).toMatchObject({
			state: "ready",
			generation: 1,
			turn: 1,
		});
	});

	it("a provider change in one shell replaces the tracker", async () => {
		const h = await running();
		await turn(h);
		await h.show(EXITED.claude);
		h.publish(T1, "codex");
		await h.show(WORKING.codex);
		h.codexReply(DONE);
		await h.show(IDLE.codex);
		expect(h.latest()).toMatchObject({
			...UNBOUND,
			provider: "codex",
			// Claude's exit made the second, the switch the third.
			generation: 3,
			turn: 1,
		});
		h.register(T1, "codex");
		await h.show(WORKING.codex);
		h.codexReply(DONE);
		await h.show(IDLE.codex);
		expect(h.latest()).toMatchObject({ state: "ready", provider: "codex" });
	});

	it("noteAgent rejects a worktree that is not the terminal's own", async () => {
		const h = shadow();
		h.open();
		h.publish(T1, "claude", { worktreeId: "wt-other" });
		await h.show(WORKING.claude);
		expect(h.records).toEqual([]);
	});

	it("a publication for a terminal that is gone is ignored", async () => {
		const h = shadow();
		h.open();
		h.sessions.get(T1)!.status = "exited";
		h.publish();
		h.publish("never-listed");
		h.service.noteAgent({
			worktreeId: WORKTREE,
			terminalSessionId: null,
			provider: "claude",
			agentDetected: true,
		});
		await h.show(WORKING.claude);
		expect(h.records).toEqual([]);
	});

	it("never takes or disposes the mirror", async () => {
		const h = shadow();
		const mirrors = [h.open(), h.open(T2)];
		const disposals = mirrors.map((mirror) => vi.spyOn(mirror, "dispose"));
		h.publish();
		await turn(h);
		await h.show(EXITED.claude);
		h.publish(T1, "codex");
		await h.show(APPROVAL.codex);
		h.publish(T1, null, { agentDetected: false });
		h.publish(T2);
		await h.show(WORKING.claude, T2);
		h.service.noteTerminalExit(T1);
		h.service.dispose();
		await h.advance(1_000);
		expect(h.latest(T2)).toMatchObject({ state: "working" });
		expect(h.source.takeMirror).not.toHaveBeenCalled();
		for (const dispose of disposals) expect(dispose).not.toHaveBeenCalled();
		for (const mirror of mirrors) {
			mirror.write("\x1bcstill here");
			await mirror.drained();
			expect(mirror.snapshotLineText(0)).toBe("still here");
		}
	});

	it("the last parsed frame is always sampled", async () => {
		const h = await running();
		const { cols, rows } = APPROVAL.claude;
		h.mirrors.get(T1)!.resize(cols, rows);
		const drained = vi.spyOn(h.mirrors.get(T1)!, "drained");
		const chunk = `${"x".repeat(100)}\r\n`.repeat(256);
		for (let i = 0; i < 199; i++) h.write(T1, chunk);
		h.write(T1, drawing(APPROVAL.claude));
		// One wait however many chunks arrive meanwhile.
		expect(drained).toHaveBeenCalledTimes(1);
		// Nothing is parsed yet, so no sample may be taken however late it is.
		h.clock.advanceTo(h.clock.now() + 500);
		await h.advance(2_000);
		expect(h.latest()).toMatchObject({ state: "explicit-waiting" });
	});

	it("a dialog quoted in a reply longer than the screen is no wait", async () => {
		const h = await running();
		await h.show(WORKING.claude);
		await h.show({
			...BLANK,
			lines: [
				"  Do you want to proceed?",
				"  ❯ 1. Yes",
				"    2. No",
				"  Enter to confirm · Esc to cancel",
			],
			cursorRow: 4,
			cursorCol: 0,
		});
		await h.advance(11_000);
		expect(h.candidates().map((c) => c.state)).toEqual(["working", "unknown"]);
	});

	it("waits again for output that arrived during a wait", async () => {
		const h = await running();
		const parsed: (() => void)[] = [];
		h.mirrors.get(T1)!.drained = () =>
			new Promise<void>((resolve) => parsed.push(resolve));
		const flush = () => new Promise((resolve) => setImmediate(resolve));
		h.service.noteActivity(T1);
		h.service.noteActivity(T1);
		h.service.noteActivity(T1);
		await flush();
		expect(parsed).toHaveLength(1);
		parsed[0]!();
		await flush();
		expect(parsed).toHaveLength(2);
		parsed[1]!();
		await flush();
		expect(parsed).toHaveLength(2);
	});

	it("a restarted terminal starts clean", async () => {
		const h = await running();
		await turn(h);
		h.exit();
		expect(h.latest()).toMatchObject({
			state: "unknown",
			rule: "terminal.exit",
		});
		h.open(T2);
		h.publish(T2);
		await h.show(WORKING.claude, T2);
		expect(h.candidates(T2)).toEqual([
			expect.objectContaining({ generation: 1, turn: 1, state: "working" }),
		]);
		const prompt = h.claude.prompt();
		h.claude.reply(prompt, DONE);
		await h.show(IDLE.claude, T2);
		expect(h.latest(T2)).toMatchObject(UNBOUND);
		expect(h.clock.pendingTimers()).toBe(0);
	});
});

describe("AttentionShadowService bindings", () => {
	it.each([
		["a registration", "after"],
		["a registration", "before"],
		["a launch line", "after"],
		["a launch line", "before"],
	])("binds from %s that comes %s the publication", async (from, when) => {
		const h = shadow();
		h.open();
		const name = () => {
			if (from === "a registration") h.register();
			else h.service.noteInput(T1, `${RESUME.claude}\r`);
		};
		if (when === "before") name();
		h.publish();
		if (when === "after") name();
		await h.advance(500);
		expect(await turn(h, QUESTION)).toMatchObject({
			state: "conversational-waiting",
		});
	});

	it("a resume line typed into a running agent does not bind", async () => {
		const h = await running({ bound: false });
		await h.show(WORKING.claude);
		h.service.noteInput(T1, `${RESUME.claude}\n`);
		expect(await turn(h)).toMatchObject(UNBOUND);
	});

	describe("a line sent to an agent that has only just drawn its screen", () => {
		const OTHER = { resumeCommand: `claude --resume ${OTHER_ID}` };
		/** T1 at rest on its own conversation, and T2 about to hold another. */
		async function two() {
			const h = await running();
			await turn(h);
			h.open(T2);
			const settled = h.candidates().length;
			return { h, later: () => h.candidates().slice(settled) };
		}
		async function draw(h: Shadow, wait: number) {
			h.mirrors.get(T2)!.resize(IDLE.claude.cols, IDLE.claude.rows);
			h.write(T2, drawing(IDLE.claude));
			await h.advance(wait);
		}

		it.each([
			["another terminal's resume line", `${RESUME.claude}\r`, 0],
			["another terminal's resume line", `${RESUME.claude}\r`, 150],
			["another terminal's resume line", `${RESUME.claude}\r`, 350],
			["a bare launch line", "claude\r", 0],
			["a bare launch line", "claude\r", 150],
			["a bare launch line", "claude\r", 350],
		])("%s (%j) after %i ms is a message", async (_, line, wait) => {
			const { h, later } = await two();
			h.publish(T2);
			h.register(T2, "claude", OTHER);
			await draw(h, wait);
			h.service.noteInput(T2, line);
			await h.advance(1_000);
			expect(later()).toEqual([]);
			await turn2(h, T2);
			await giveUp(h);
			// Its own claim stands: only the transcript is missing.
			expect(h.latest(T2)).toMatchObject({ rule: "reply.not-found" });
		});

		it.each<[string, string | undefined]>([
			["not published yet", undefined],
			["published as Cursor's", "cursor"],
			["published as the other CLI's", "codex"],
		])("in a terminal %s it is a message", async (_, provider) => {
			const { h, later } = await two();
			if (provider) h.publish(T2, provider);
			await draw(h, 1_000);
			h.service.noteInput(T2, `${RESUME.claude}\r`);
			await h.advance(1_000);
			expect(later()).toEqual([]);
		});

		const composer = IDLE.codex.lines.findIndex((l) => l.startsWith("›"));
		const upTo = (row: string) => [...IDLE.codex.lines.slice(0, composer), row];
		it.each<[string, Partial<ScreenFrame>]>([
			["its whole composer", {}],
			["no footer yet", { lines: upTo(IDLE.codex.lines[composer]) }],
			[
				"no placeholder yet",
				{ lines: [...upTo("› "), ...IDLE.codex.lines.slice(composer + 1)] },
			],
			[
				"neither yet, the cursor still on its way",
				{ lines: upTo("› "), cursorRow: 0, cursorCol: 2 },
			],
			[
				"neither yet, the cursor short of its place",
				{ lines: upTo("›"), cursorRow: composer, cursorCol: 1 },
			],
		])("from Codex with %s it is a message", async (_, part) => {
			for (const provider of [undefined, "codex", "cursor"]) {
				const { h, later } = await two();
				if (provider) h.publish(T2, provider);
				h.mirrors.get(T2)!.resize(IDLE.codex.cols, IDLE.codex.rows);
				h.write(T2, drawing({ ...IDLE.codex, ...part }));
				await h.advance(0);
				h.service.noteInput(T2, `${RESUME.claude}\r`);
				await h.advance(1_000);
				expect(later(), provider).toEqual([]);
			}
		});

		describe("after the last agent left and another was started", () => {
			const STARTS: [string, (h: Shadow, p: AttentionProvider) => void][] = [
				["by a line", (h, p) => h.service.noteInput(T2, `${p}\r`)],
				[
					"by an alias, then registered",
					(h, p) => h.register(T2, p, p === "claude" ? OTHER : {}),
				],
				["by an alias", (h) => h.service.noteInput(T2, "cc\r")],
			];

			const half = (p: AttentionProvider) => ({
				...IDLE[p],
				lines: IDLE[p].lines.slice(0, IDLE[p].cursorRow + 1),
			});
			const boxOf = (p: AttentionProvider) => ({
				...IDLE[p],
				lines: half(p).lines.slice(-2),
				cursorRow: 1,
			});

			it.each(
				PROVIDERS.flatMap((p) =>
					STARTS.flatMap(([how, start]) => {
						const screens = [
							["its input box", IDLE[p]],
							["work", WORKING[p]],
							["a dialog", APPROVAL[p]],
							["half its input box", half(p)],
							["half of it, below the exit", boxOf(p)],
						] as const;
						// Without word of a start, a shell could have drawn the half.
						return screens
							.slice(0, how === "by an alias" ? 3 : 5)
							.map(([name, screen]) => [p, how, name, screen, start] as const);
					}),
				),
			)(
				"%s %s: a resume line sent to %s is a message",
				async (provider, _how, name, screen, start) => {
					for (const wait of [0, 150, 350]) {
						const { h, later } = await two();
						h.publish(T2, provider);
						await h.show(IDLE[provider], T2);
						await h.show(EXITED[provider], T2);
						start(h, provider);
						if (name.endsWith("below the exit")) {
							h.write(T2, drawingBelow(EXITED[provider], screen));
						} else {
							h.mirrors.get(T2)!.resize(screen.cols, screen.rows);
							h.write(T2, drawing(screen));
						}
						await h.advance(wait);
						h.service.noteInput(T2, `${RESUME.claude}\r`);
						await h.advance(1_000);
						expect(later(), `${wait} ms`).toEqual([]);
					}
				},
			);
		});

		it.each(PROVIDERS)(
			"with %s's own menu open it is a message",
			async (provider) => {
				for (const published of [false, true]) {
					const { h, later } = await two();
					if (published) h.publish(T2, provider);
					h.register(T2, provider, provider === "claude" ? OTHER : {});
					await h.show(PICKER[provider], T2);
					h.service.noteInput(T2, `${RESUME.claude}\r`);
					await h.advance(1_000);
					expect(later()).toEqual([]);
				}
			},
		);

		it("still is one when the agent's screen can no longer be read", async () => {
			const { h, later } = await two();
			h.publish(T2);
			await h.show(IDLE.claude, T2);
			await h.show(BLANK, T2);
			await h.advance(11_000);
			expect(h.latest(T2)).toMatchObject({ state: "unknown" });
			h.service.noteInput(T2, `${RESUME.claude}\r`);
			await h.advance(1_000);
			expect(later()).toEqual([]);
		});
	});

	describe("a resume line sent to a bare shell binds", () => {
		/** `prompt` below what is left of `screen`, with the cursor at its end. */
		function under(screen: ScreenFrame, prompt: string): ScreenFrame {
			const left = screen.lines.join("\n").trimEnd();
			const lines = `${left}\n${prompt}`.split("\n");
			const cursorRow = lines.length - 1;
			const cursorCol = lines[cursorRow].length;
			return { ...screen, lines, cursorRow, cursorCol, title: null };
		}
		const PROMPT = "\x1bc~/repo on main\r\n❯ ";
		const typed = (h: Shadow) => {
			h.write(T1, RESUME.claude);
			h.service.noteInput(T1, `${RESUME.claude}\r`);
		};

		it.each<[string, (h: Shadow) => Promise<void>]>([
			[
				"in a terminal nobody has published",
				async (h) => {
					typed(h);
					h.publish();
				},
			],
			[
				"published as the agent's before the line is sent",
				async (h) => {
					h.publish();
					await h.advance(1_000);
					typed(h);
				},
			],
			[
				"published as another agent's",
				async (h) => {
					h.publish(T1, "cursor");
					typed(h);
					h.publish();
				},
			],
			[
				"right after an agent left",
				async (h) => {
					h.publish();
					await h.show(IDLE.claude);
					await h.show(EXITED.claude);
					h.service.noteInput(T1, `${RESUME.claude}\r`);
				},
			],
			[
				"after an agent left with its composer still drawn",
				async (h) => {
					h.publish();
					await h.show(IDLE.claude);
					await h.show(EXITED.claude);
					h.write(T1, drawing(under(IDLE.claude, "$ ")));
					await h.advance(0);
					h.service.noteInput(T1, `${RESUME.claude}\r`);
				},
			],
			...([null, "claude", "cursor"] as const).map(
				(as): [string, (h: Shadow) => Promise<void>] => [
					`after an agent was killed, published as ${as}`,
					async (h) => {
						if (as) h.publish(T1, as);
						await h.show(IDLE.claude);
						h.write(T1, drawing(under(IDLE.claude, "$ ")));
						await h.advance(1_000);
						typed(h);
						if (as === "cursor") none(h);
						h.publish();
						await h.advance(500);
					},
				],
			),
			...["$ ", "❯ ", "❯ claude", "› ", "", `${"─".repeat(100)}\n❯ `].flatMap(
				(prompt) =>
					PROVIDERS.map((provider): [string, (h: Shadow) => Promise<void>] => [
						`at ${JSON.stringify(prompt.slice(-10))} under the composer that ${provider} left`,
						async (h) => {
							h.publish(T1, provider);
							await h.show(IDLE[provider]);
							await h.show(EXITED[provider]);
							h.write(T1, drawing(under(IDLE[provider], prompt)));
							await h.advance(0);
							h.service.noteInput(T1, `${RESUME.claude}\r`);
							h.publish(T1, "claude");
						},
					]),
			),
			[
				"after an agent left and the shell was cleared",
				async (h) => {
					h.publish();
					await h.show(IDLE.claude);
					await h.show(EXITED.claude);
					h.write(T1, PROMPT);
					await h.advance(1_000);
					typed(h);
				},
			],
		])("%s", async (_, start) => {
			const h = shadow();
			h.open();
			h.write(T1, PROMPT);
			await h.advance(0);
			await start(h);
			await h.advance(500);
			expect(await turn(h, QUESTION)).toMatchObject({
				state: "conversational-waiting",
			});
		});
	});

	it.each([
		["alone", "› "],
		["under the folder's line", "~/repo on main\r\n› "],
		["under a command that printed nothing", "› cd ~/repo\r\n› "],
		["under a command's output", "› ls\r\nREADME.md\r\n› "],
	])(
		"a resume line binds at a prompt like Codex's composer, %s",
		async (_, prompt) => {
			for (const [provider, published] of [
				["claude", undefined],
				["claude", "claude"],
				["claude", "cursor"],
				["claude", "codex"],
				["codex", undefined],
				["codex", "codex"],
			] as const) {
				const h = shadow();
				h.open();
				h.write(T1, `\x1bc${prompt}`);
				if (published) h.publish(T1, published);
				await h.advance(1_000);
				h.service.noteInput(T1, `${RESUME[provider]}\r`);
				h.write(T1, `${RESUME[provider]}\r\n`);
				h.publish(T1, provider);
				await h.advance(500);
				await h.show(WORKING[provider]);
				await h.show(IDLE[provider]);
				await giveUp(h);
				// Its claim was taken: only the transcript is missing.
				expect(h.latest(), `${provider}, ${published}`).toMatchObject({
					rule: "reply.not-found",
				});
			}
		},
	);

	it("a line is still a launch when the screen cannot be looked at", async () => {
		const h = shadow();
		h.open();
		h.publish();
		h.source.getMirror = () => {
			throw new Error("no mirror");
		};
		h.service.noteInput(T1, `${RESUME.claude}\r`);
		h.source.getMirror = (id) => h.mirrors.get(id);
		await h.advance(500);
		expect(await turn(h)).toMatchObject({ state: "ready" });
	});

	it("a second launch line before the agent shows anything replaces the first", async () => {
		const h = await running({ bound: false });
		h.service.noteInput(T1, `claude --resume ${OTHER_ID}\n`);
		h.service.noteInput(T1, `${RESUME.claude}\n`);
		expect(await turn(h)).toMatchObject({ state: "ready", generation: 1 });
	});

	it("a fresh start before the agent shows anything drops the claim", async () => {
		const h = await running({ bound: false });
		h.service.noteInput(T1, `${RESUME.claude}\n`);
		h.service.noteInput(T1, "claude\n");
		expect(await turn(h)).toMatchObject(UNBOUND);
	});

	it.each([
		["is still being typed", [RESUME.claude]],
		["comes key by key", [...`${RESUME.claude}\r`]],
		["is one of several lines", [`ls\n${RESUME.claude}\n`]],
		["does more than resume", [`${RESUME.claude} --fork-session\n`]],
		["is followed by a fresh start", [`${RESUME.claude}\n`, "claude\n"]],
	])("a resume line that %s does not bind", async (_, inputs) => {
		const h = shadow();
		h.open();
		for (const data of inputs) h.service.noteInput(T1, data);
		h.publish();
		await h.advance(500);
		expect(await turn(h)).toMatchObject(UNBOUND);
	});

	it("a launch line binds again once the agent has left", async () => {
		const h = await running({ bound: false });
		await h.show(EXITED.claude);
		h.service.noteInput(T1, `${RESUME.claude}\n`);
		expect(await turn(h)).toMatchObject({ state: "ready", generation: 2 });
	});

	it.each(PROVIDERS)(
		"a resume line binds after a launch of %s that failed below its exit",
		async (provider) => {
			for (const prompt of ["$ ", "~/repo\r\n", "a: 1\r\n\r\n"]) {
				const h = shadow();
				h.open();
				h.publish(T1, provider);
				await h.advance(500);
				await h.show(IDLE[provider]);
				await h.show(EXITED[provider]);
				h.service.noteInput(T1, `${provider}\r`);
				h.write(T1, `${provider}: command not found\r\n${prompt}`);
				await h.advance(1_000);
				h.service.noteInput(T1, `${RESUME[provider]}\r`);
				await h.show(WORKING[provider]);
				await h.show(IDLE[provider]);
				await giveUp(h);
				// Its claim was taken: only the transcript is missing.
				expect(h.latest(), prompt).toMatchObject({ rule: "reply.not-found" });
			}
		},
	);

	it("a fresh start drops the claim of a launch line after an exit", async () => {
		const h = await running({ bound: false });
		await h.show(EXITED.claude);
		h.service.noteInput(T1, `${RESUME.claude}\n`);
		h.service.noteInput(T1, "claude\n");
		expect(await turn(h)).toMatchObject(UNBOUND);
	});

	it("an exit releases the binding", async () => {
		const h = await running();
		await turn(h);
		await h.show(EXITED.claude);
		expect(await turn(h)).toMatchObject({ ...UNBOUND, generation: 2 });
	});

	it("another conversation rebinds; the same one changes nothing", async () => {
		const h = await running();
		await turn(h);
		const changes = h.candidates().length;
		h.register();
		await h.advance(1_000);
		expect(h.candidates()).toHaveLength(changes);
		h.register(T1, "claude", {
			resumeCommand: "claude --resume 99999999-9999-4999-8999-999999999999",
		});
		await h.advance(5_000);
		expect(h.candidates().slice(changes)[0]).toMatchObject({
			rule: "conversation.rebound",
			generation: 2,
		});
		expect(h.latest()).toMatchObject({ rule: "reply.not-found" });
	});

	it("a registration for a dead terminal is ignored", async () => {
		const h = shadow();
		h.open();
		h.sessions.get(T1)!.status = "exited";
		h.register();
		h.sessions.get(T1)!.status = "running";
		h.publish();
		await h.advance(500);
		expect(await turn(h)).toMatchObject(UNBOUND);
	});

	it.each([
		["before a terminal's", UNBOUND],
		["after a terminal's", { state: "ready" }],
	])(
		"a registration sent in the millisecond %s exit and new start",
		async (when, verdict) => {
			const h = await running({ bound: false });
			const early = h.send();
			h.exit();
			h.open();
			const taken = when.startsWith("before") ? early : h.send();
			taken();
			h.publish();
			await h.advance(500);
			expect(await turn(h)).toMatchObject(verdict);
		},
	);

	describe("exit, resume line and registration within one millisecond", () => {
		/** What a turn says when the newest of the three was this one. */
		const NEWEST = {
			exit: UNBOUND,
			line: { state: "unknown", rule: "reply.not-found" },
			registration: { state: "ready" },
		};
		type Event = keyof typeof NEWEST;
		const orders: Event[][] = [
			["exit", "line", "registration"],
			["exit", "registration", "line"],
			["line", "exit", "registration"],
			["line", "registration", "exit"],
			["registration", "exit", "line"],
			["registration", "line", "exit"],
		];

		it.each(
			orders.flatMap((order) =>
				["at once", "last"].map((taken) => [order.join(", "), taken, order]),
			) as [string, string, Event[]][],
		)("%s, the registration taken %s", async (_, taken, order) => {
			const h = await running({ bound: false });
			await h.show(IDLE.claude);
			const start = h.clock.now();
			let accept = () => {};
			const events = {
				line: () => h.service.noteInput(T1, `claude --resume ${OTHER_ID}\r`),
				registration: () => {
					accept = h.send();
					if (taken === "at once") accept();
				},
				exit: () => h.write(T1, drawing(EXITED.claude)),
			};
			for (const event of order) {
				events[event]();
				await h.settle();
			}
			if (taken === "last") accept();
			expect(h.clock.now()).toBe(start);
			await h.advance(100);
			expect(h.candidates().map((c) => c.rule)).toContain("claude.exited");
			await turn(h);
			await giveUp(h);
			// To an agent that has registered, the line is a message.
			const isMessage = taken === "at once" && order[1] === "registration";
			const newest = isMessage && order[2] === "line" ? order[1] : order[2];
			expect(h.latest()).toMatchObject(NEWEST[newest]);
		});
	});

	it("of two registrations sent in one millisecond the second one counts", async () => {
		for (const acknowledged of [
			[0, 1],
			[1, 0],
		]) {
			const h = await running({ bound: false });
			const other = { resumeCommand: `claude --resume ${OTHER_ID}` };
			const sent = [h.send(), h.send(T1, "claude", other)];
			for (const i of acknowledged) sent[i]();
			await turn(h, QUESTION);
			await giveUp(h);
			expect(h.latest()).toMatchObject({ rule: "reply.not-found" });
		}
	});

	describe("a registration that arrives late", () => {
		/** Sent before `newer` happened, and acknowledged after it. */
		async function late(newer: (h: Shadow) => void) {
			const h = await running({ bound: false });
			const accept = h.send();
			newer(h);
			await h.advance(500);
			await h.show(WORKING.claude);
			accept();
			return h;
		}
		const resume = `claude --resume ${OTHER_ID}`;

		it.each<[string, (h: Shadow) => void]>([
			[
				"a newer registration",
				(h) => h.register(T1, "claude", { resumeCommand: resume }),
			],
			["a newer resume line", (h) => h.service.noteInput(T1, `${resume}\r`)],
			["a newer fresh start", (h) => h.service.noteInput(T1, "claude\r")],
		])("does not undo %s", async (_, newer) => {
			const h = await late(newer);
			expect(h.candidates().map((c) => c.rule)).not.toContain(
				"conversation.rebound",
			);
			h.claude.reply(h.claude.prompt(), QUESTION);
			await h.show(IDLE.claude);
			await giveUp(h);
			expect(h.latest()!.rule).toMatch(/^reply\.(not-found|unbound)$/);
		});

		it("counts when nothing accepted is newer", async () => {
			// One for the other CLI's conversation never named this agent's.
			const h = await late((h) => h.register(T1, "codex"));
			h.claude.reply(h.claude.prompt(), DONE);
			await h.show(IDLE.claude);
			expect(h.latest()).toMatchObject({ state: "ready" });
		});
	});

	it.each([["codex"], ["cursor"], [null]])(
		"a registration sent before the terminal was published as %s's is not the next agent's",
		async (between) => {
			const h = await running({ bound: false });
			await h.show(IDLE.claude);
			const accept = h.send();
			h.publish(T1, between, { agentDetected: between !== null });
			await h.show(between === "codex" ? IDLE.codex : BLANK);
			h.publish();
			await h.show(WORKING.claude);
			accept();
			h.claude.reply(h.claude.prompt(), QUESTION);
			await h.show(IDLE.claude);
			expect(h.latest()).toMatchObject(UNBOUND);
		},
	);

	it("a registration sent before another CLI's agent was here is not the next one's", async () => {
		const h = shadow();
		h.open();
		const accept = h.send();
		h.publish(T1, "codex");
		await h.show(IDLE.codex);
		h.publish();
		await h.show(WORKING.claude);
		accept();
		h.claude.reply(h.claude.prompt(), QUESTION);
		await h.show(IDLE.claude);
		expect(h.latest()).toMatchObject(UNBOUND);
	});

	const none = (h: Shadow) => h.publish(T1, null, { agentDetected: false });
	const line = (h: Shadow) => h.service.noteInput(T1, `${RESUME.claude}\r`);
	const WAITING = { state: "conversational-waiting" };
	it.each<[string, object, ((h: Shadow) => void)[]]>([
		["registered, none", UNBOUND, [(h) => h.register(), none]],
		[
			"registered, Cursor",
			UNBOUND,
			[(h) => h.register(), (h) => h.publish(T1, "cursor")],
		],
		[
			"registered, Codex",
			UNBOUND,
			[(h) => h.register(), (h) => h.publish(T1, "codex")],
		],
		["none, registered", WAITING, [none, (h) => h.register()]],
		[
			"none, registered, none again",
			WAITING,
			[none, (h) => h.register(), none],
		],
		["a resume line, none", WAITING, [line, none]],
		["a resume line, Cursor", UNBOUND, [line, (h) => h.publish(T1, "cursor")]],
	])("%s, then Claude: whose is the name?", async (_, verdict, steps) => {
		const h = shadow();
		h.open();
		for (const step of steps) step(h);
		h.publish();
		await h.advance(500);
		expect(await turn(h, QUESTION)).toMatchObject(verdict);
	});

	describe("an agent that is there takes a resume line as a message", () => {
		const OTHER = { resumeCommand: `claude --resume ${OTHER_ID}` };
		/** Whether T1 keeps its conversation as T2 is sent a line that names it. */
		async function keeps(prepare: (h: Shadow) => Promise<void>) {
			const h = await running();
			expect(await turn(h)).toMatchObject({ state: "ready" });
			h.open(T2);
			await prepare(h);
			h.service.noteInput(T2, `${RESUME.claude}\r`);
			await h.advance(1_000);
			return h.latest()?.state === "ready";
		}

		it.each([0, 100, 500])(
			"registered %i ms ago under the last one's words",
			async (wait) => {
				const kept = await keeps(async (h) => {
					h.publish(T2);
					await h.show(IDLE.claude, T2);
					await h.show(EXITED.claude, T2);
					h.register(T2, "claude", OTHER);
					await h.advance(wait);
				});
				expect(kept).toBe(true);
			},
		);

		it.each<[string, ScreenFrame, string | null]>([
			["a menu, published", PICKER.claude, "claude"],
			["a menu, not published", PICKER.claude, null],
			["Codex's menu, published", PICKER.codex, "codex"],
			["Codex's menu, not published", PICKER.codex, null],
			["an input box, not published", IDLE.claude, null],
			["an input box, as Cursor's", IDLE.claude, "cursor"],
			["Codex's composer, as Claude's", IDLE.codex, "claude"],
			["a dialog, not published", APPROVAL.claude, null],
		])("seen by %s, then nothing", async (_, screen, provider) => {
			const kept = await keeps(async (h) => {
				if (provider) h.publish(T2, provider);
				await h.show(screen, T2);
				await h.show(BLANK, T2);
			});
			expect(kept).toBe(true);
		});

		it.each<[string, ScreenFrame, string | null]>([
			["published", IDLE.claude, "claude"],
			["not published", IDLE.claude, null],
			["as Cursor's", PICKER.claude, "cursor"],
		])("but not once it has left: %s", async (_, screen, provider) => {
			const kept = await keeps(async (h) => {
				if (provider) h.publish(T2, provider);
				await h.show(screen, T2);
				await h.show(EXITED.claude, T2);
				await h.show(BLANK, T2);
			});
			expect(kept).toBe(false);
		});

		it("nor for a Codex dialog that a shell command printed", async () => {
			const kept = await keeps(async (h) => {
				const lines = [
					...APPROVAL.codex.lines.join("\n").trimEnd().split("\n"),
				];
				const cursorRow = lines.length;
				await h.show({ ...APPROVAL.codex, lines, cursorRow }, T2);
				await h.show(BLANK, T2);
			});
			expect(kept).toBe(false);
		});
	});

	describe("an exit line that is older than the agent", () => {
		/** Prints one far above the end of the output, then what `start` does. */
		async function clearedBelow(id: string, h: Shadow, start: () => void) {
			h.write(id, `output\r\n${RESUME.claude}\r\n${"output\r\n".repeat(20)}`);
			await h.advance(500);
			start();
			h.write(id, "\x1b[3;1H\x1b[J$ ");
			await h.advance(500);
		}

		it("is not that of one that registered, once what is between is cleared", async () => {
			const h = await running();
			expect(await turn(h)).toMatchObject({ state: "ready" });
			h.open(T2);
			await clearedBelow(T2, h, () =>
				h.register(T2, "claude", {
					resumeCommand: `claude --resume ${OTHER_ID}`,
				}),
			);
			h.service.noteInput(T2, `${RESUME.claude}\r`);
			await h.advance(500);
			expect(h.latest()).toMatchObject({ state: "ready" });
		});

		it("takes no name from a resume line, once what is between is cleared", async () => {
			const h = shadow();
			h.open();
			await clearedBelow(T1, h, () => line(h));
			h.publish();
			await h.advance(500);
			expect(await turn(h)).toMatchObject({ state: "ready" });
		});

		it("takes no name from a registration that is still on its way", async () => {
			const h = await running({ bound: false });
			await h.show(IDLE.claude);
			await h.show(EXITED.claude);
			const accept = h.send();
			h.write(T1, " ");
			await h.advance(500);
			accept();
			expect(await turn(h)).toMatchObject({ state: "ready" });
		});
	});

	describe("what a terminal went through decides whose a name is", () => {
		type Publication = string | null;
		/** How T2 was published. Its first agent is seen unless said otherwise. */
		const PASTS: [string, Publication[], { unseen?: true }?][] = [
			["never published", []],
			["published, nothing drawn yet", ["claude"], { unseen: true }],
			["published", ["claude"]],
			["then without an agent", ["claude", null]],
			["then as Cursor's", ["claude", "cursor"]],
			["then as Cursor's, then without", ["claude", "cursor", null]],
			["without an agent and back", ["claude", null, "claude"]],
			["as Cursor's, without and back", ["claude", "cursor", null, "claude"]],
			["as Codex's and back", ["claude", "codex", "claude"]],
		];
		const SCREENS = {
			"nothing a reader knows": { ...BLANK, lines: ["", "a table"] },
			"an input box": IDLE.claude,
			"a menu": PICKER.claude,
			"a dialog": APPROVAL.claude,
			"an exit": EXITED.claude,
		};

		it.each(
			(Object.keys(SCREENS) as (keyof typeof SCREENS)[]).flatMap((name) =>
				(["line", "registration"] as const).flatMap((by) =>
					PASTS.flatMap(([past, publications, { unseen } = {}]) =>
						[false, true].map(
							(registered) =>
								[
									by,
									name,
									`${past}${registered ? ", registered" : ""}`,
									{ publications, unseen, registered },
								] as const,
						),
					),
				),
			),
		)(
			"a %s, on a screen with %s: %s",
			async (by, name, _, { publications, unseen, registered }) => {
				// T1 holds the conversation. Only a second claim withdraws it.
				const h = await running();
				await turn(h);
				const before = h.candidates().length;
				const show = async (frame: ScreenFrame) => {
					h.mirrors.get(T2)!.resize(frame.cols, frame.rows);
					h.write(T2, drawing(frame));
					for (let i = 0; i < 5; i++) {
						await h.settle();
						h.clock.advanceTo(h.clock.now() + 200);
					}
					await h.settle();
				};
				h.open(T2);
				const [first, ...rest] = publications;
				if (first) h.publish(T2, first);
				if (first && !unseen) await show(IDLE.claude);
				const accept = h.send(T2);
				for (const next of rest) {
					h.publish(T2, next, { agentDetected: next !== null });
				}
				if (registered) {
					const resumeCommand = `claude --resume ${OTHER_ID}`;
					h.register(T2, "claude", { resumeCommand });
				}
				await show(SCREENS[name]);
				if (by === "line") h.service.noteInput(T2, `${RESUME.claude}\r`);
				else accept();

				const isAgents = !/exit|knows/.test(name);
				// No agent is there any more, says the app.
				const isThere =
					registered || (!!first && !unseen && !publications.includes(null));
				const claims =
					by === "line"
						? name === "an exit" || !(isAgents || isThere)
						: !registered && rest.length === 0 && name !== "an exit";
				expect(h.candidates().length > before).toBe(claims);
			},
		);
	});

	it.each<[string, (h: Shadow) => Promise<void>]>([
		[
			"seen to leave",
			async (h) => {
				h.publish(T2);
				h.register(T2, "claude", {
					resumeCommand: `claude --resume ${OTHER_ID}`,
				});
				await h.show(IDLE.claude, T2);
				await h.show(EXITED.claude, T2);
			},
		],
		[
			"that left before it was published",
			async (h) => {
				h.register(T2, "claude", {
					resumeCommand: `claude --resume ${OTHER_ID}`,
				});
				await h.show(EXITED.claude, T2);
				h.service.noteInput(T2, "claude\r");
			},
		],
	])(
		"a registered agent %s takes no line typed into the cleared shell",
		async (_, leave) => {
			const h = await running();
			await turn(h);
			const settled = h.candidates().length;
			h.open(T2);
			await leave(h);
			await h.show({ ...BLANK, lines: ["$ "], cursorCol: 2 }, T2);
			expect(h.candidates()).toHaveLength(settled);
			h.service.noteInput(T2, `${RESUME.claude}\r`);
			expect(h.candidates().length).toBeGreaterThan(settled);
		},
	);

	it("a registration older than the last exit is ignored", async () => {
		const h = await running({ bound: false });
		const accept = h.send();
		await h.show(EXITED.claude);
		accept();
		expect(await turn(h)).toMatchObject(UNBOUND);
	});

	it.each([
		["another worktree", "claude", { worktreeId: "wt-other" }],
		["another provider", "codex", {}],
		["no conversation", "claude", { resumeCommand: "codex resume --last" }],
	] as const)(
		"a registration for %s is ignored",
		async (_, provider, extra) => {
			const h = await running({ bound: false });
			h.register(T1, provider, extra);
			expect(await turn(h)).toMatchObject(UNBOUND);
		},
	);

	it.each([
		["codex", UNBOUND],
		["cursor", UNBOUND],
		["claude-code", UNBOUND],
		["claude", { state: "ready" }],
		["Claude", { state: "ready" }],
	])(
		"a Claude command registered for %j is judged by both",
		async (provider, verdict) => {
			for (const when of ["before", "after"]) {
				const h = shadow();
				h.open();
				if (when === "after") h.publish();
				h.register(T1, "claude", { provider });
				if (when === "before") h.publish();
				await h.advance(500);
				expect(await turn(h), when).toMatchObject(verdict);
			}
		},
	);

	it("a duplicate claim makes both abstain", async () => {
		const h = await running();
		expect(await turn(h)).toMatchObject({ state: "ready" });
		h.open(T2);
		h.publish(T2);
		h.register(T2);
		expect(h.latest()).toMatchObject({
			state: "unknown",
			rule: "conversation.rebound",
		});
		await h.advance(1_000);
		expect(h.latest()).toMatchObject({ rule: "reply.duplicate-claim" });
		expect(await turn(h, DONE, T2)).toMatchObject({
			rule: "reply.duplicate-claim",
		});
		h.exit(T1);
		expect(await turn(h, DONE, T2)).toMatchObject({ state: "ready" });
	});
});

describe("AttentionShadowService dialogs after an exit", () => {
	/** A terminal whose agent worked, then quit. */
	async function quit(provider: AttentionProvider) {
		const h = shadow();
		h.open();
		h.publish(T1, provider);
		await h.show(WORKING[provider]);
		await h.show(EXITED[provider]);
		expect(h.latest()).toMatchObject({ rule: `${provider}.exited` });
		return h;
	}
	const states = (h: Shadow) => h.candidates().map((c) => c.state);

	it.each(
		PROVIDERS.flatMap((provider) => [
			[provider, "nothing", []] as const,
			[provider, "a shell command", ["cat build.log\n"]] as const,
			[provider, "an alias", ["cc\n"]] as const,
			[provider, "a line typed key by key", [...`${provider}\r`]] as const,
			[
				provider,
				"the other agent's launch",
				[provider === "claude" ? "codex\n" : "claude\n"],
			] as const,
		]),
	)(
		"%s: after %s a dialog is a wait only once an agent was seen",
		async (provider, _, inputs) => {
			const h = await quit(provider);
			for (const data of inputs) h.service.noteInput(T1, data);
			await h.show(TRUST[provider]);
			await h.advance(20_000);
			expect(states(h)).toEqual(["working", "unknown"]);
			await h.show(IDLE[provider]);
			await h.show(APPROVAL[provider]);
			expect(states(h).slice(2)).toEqual(["idle", "explicit-waiting"]);
		},
	);

	it.each(
		PROVIDERS.flatMap((provider) => [
			[provider, "a launch line", `${provider}\n`] as const,
			[provider, "a resume line", `${RESUME[provider]}\n`] as const,
			[provider, "a registration", null] as const,
		]),
	)("%s: after %s the first dialog is a wait", async (provider, _, line) => {
		const h = await quit(provider);
		if (line === null) h.register(T1, provider);
		else h.service.noteInput(T1, line);
		await h.show(TRUST[provider]);
		expect(states(h)).toEqual(["working", "unknown", "explicit-waiting"]);
	});
});

describe("AttentionShadowService records", () => {
	it("records candidate changes and self-reports with timestamps", async () => {
		const { h } = await working();
		const ts = h.clock.now();
		const logged: AttentionLogEvent = {
			type: "mcp",
			ts,
			worktreeId: WORKTREE,
			provider: null,
			state: "waiting",
			summary: "secret summary",
			task: "secret task",
			nextAction: "secret action",
		};
		h.service.noteReportedEvent(logged);
		await h.advance(500);
		expect(h.of("candidate").at(-1)).toMatchObject({
			state: "working",
			ts: expect.any(Number),
			since: expect.any(Number),
		});
		expect(h.of("report")).toEqual([
			{
				type: "report",
				ts,
				worktreeId: WORKTREE,
				state: "waiting",
				attribution: expect.objectContaining({ kind: "confirmed" }),
			},
		]);
		const shown = {
			state: "ready",
			source: "session",
			summary: "secret summary",
		};
		for (const after of [shown, null]) {
			const resolution: AttentionLogEvent = {
				type: "resolution",
				ts,
				worktreeId: WORKTREE,
				processId: null,
				provider: null,
				before: null,
				after,
			};
			h.service.noteReportedEvent(resolution);
		}
		expect(h.of("shown")).toEqual(
			[
				["ready", "session"],
				["none", "none"],
			].map(([state, source]) => ({
				type: "shown",
				ts,
				worktreeId: WORKTREE,
				state,
				source,
			})),
		);
		expect(JSON.stringify(h.records)).not.toContain("secret");
	});

	it("snapshots transitions, disagreements and random intervals", async () => {
		const { h } = await working("waiting");
		expect(h.snapshots("transition")).toHaveLength(1);
		expect(h.snapshots("transition")[0]!.frame.lines.join("")).not.toBe("");
		expect(h.snapshots("disagreement")).toEqual([]);
		await h.report("waiting");
		await h.report("waiting");
		expect(h.snapshots("disagreement")).toHaveLength(1);
		await h.show(APPROVAL.claude);
		await h.show(WORKING.claude);
		// The same turn and pair again.
		expect(h.snapshots("disagreement")).toHaveLength(1);
		expect(h.snapshots("random")).toEqual([]);
	});

	it.each([
		[0, 5],
		[1, 15],
	])(
		"random() %i spaces random snapshots %i minutes apart",
		async (value, minutes) => {
			const h = shadow({ random: () => value });
			h.open();
			h.publish();
			const started = h.clock.now();
			const span = minutes * 60_000;
			for (const round of [1, 2]) {
				await h.show(WORKING.claude);
				expect(h.snapshots("random")).toHaveLength(round - 1);
				h.clock.advanceTo(started + round * span + round * 2_000);
				// Due, but nothing new on the screen.
				await h.advance(100);
				expect(h.snapshots("random")).toHaveLength(round - 1);
				await h.show(WORKING.claude);
				expect(h.snapshots("random")).toHaveLength(round);
			}
		},
	);

	it.each<[number, string, (h: Shadow) => Promise<void>]>([
		[0, "whose agent has left", (h) => h.show(EXITED.claude)],
		[0, "where no agent was ever seen", async () => {}],
		[
			1,
			"whose agent's screen can no longer be read",
			async (h) => {
				await h.show(WORKING.claude);
				await h.show(BLANK);
				await h.advance(11_000);
				expect(h.latest()).toMatchObject({ state: "unknown" });
			},
		],
	])("takes %i random snapshots of a terminal %s", async (n, _, before) => {
		const h = shadow({ random: () => 0 });
		h.open();
		h.publish();
		await before(h);
		h.clock.advanceTo(h.clock.now() + 6 * 60_000);
		h.write(T1, "\x1bcSHELL-OUTPUT\r\n$ ");
		await h.advance(1_000);
		expect(h.snapshots("random")).toHaveLength(n);
	});

	it("an agent that comes back is captured at random again", async () => {
		const h = shadow({ random: () => 0 });
		h.open();
		h.publish();
		await h.show(EXITED.claude);
		h.clock.advanceTo(h.clock.now() + 6 * 60_000);
		await h.show(WORKING.claude);
		await h.show(IDLE.claude);
		expect(h.snapshots("random")).toHaveLength(1);
	});

	it("records missing frames and timing gaps", async () => {
		const h = await running();
		const mirror = h.mirrors.get(T1)!;
		const gaps = () => h.of("gap").map((g) => [g.kind, g.lateMs]);
		h.mirrors.delete(T1);
		h.service.noteActivity(T1);
		await h.advance(5_000);
		expect(gaps()).toEqual([["missing-frame", 0]]);
		h.mirrors.set(T1, mirror);
		await h.advance(2_000);
		h.mirrors.delete(T1);
		h.service.noteActivity(T1);
		await h.advance(500);
		expect(gaps()).toHaveLength(2);
		h.mirrors.set(T1, mirror);
		await h.advance(2_000);
		h.write(T1, "more");
		await h.settle();
		h.clock.jumpTo(h.clock.now() + 3 * 3_600_000);
		await h.settle();
		expect(gaps().at(-1)).toEqual(["late-wake", 3 * 3_600_000 - 100]);
	});

	it("takes no snapshot without a frame", async () => {
		const h = shadow();
		h.open();
		h.mirrors.delete(T1);
		h.publish();
		await h.advance(500);
		h.exit();
		expect(h.of("candidate")).toHaveLength(1);
		expect(h.of("snapshot")).toEqual([]);
	});

	it("maps candidates onto live states for comparison only", () => {
		expect(
			(
				[
					"working",
					"explicit-waiting",
					"conversational-waiting",
					"ready",
					"failed",
					"idle",
					"unknown",
				] as const
			).map(toLiveState),
		).toEqual(["active", "waiting", "waiting", "ready", "failed", null, null]);
	});
});

describe("AttentionShadowService attribution", () => {
	it("attributes a report to the one agent whose own transcript holds the call", async () => {
		const { h } = await working();
		const started = h.latest()!.since;
		expect((await h.report("waiting")).attribution).toEqual({
			kind: "confirmed",
			terminalSessionId: T1,
			provider: "claude",
			conversationId: IDS.claude,
			generation: 1,
			turn: 1,
			turnStartedAt: started,
		});
	});

	it("finds a call that is written after the report arrives", async () => {
		const h = await running();
		await h.show(WORKING.claude);
		const prompt = h.claude.prompt();
		const ts = h.clock.now();
		h.service.noteReportedEvent({
			type: "mcp",
			ts,
			worktreeId: WORKTREE,
			state: "ready",
		});
		await h.advance(1_600);
		expect(h.of("report")).toEqual([]);
		// Written late, but made before the report reached the app.
		h.claude.call(prompt, "ready", ts);
		await h.advance(400);
		expect(h.of("report")).toEqual([
			expect.objectContaining({
				ts,
				attribution: expect.objectContaining({ kind: "confirmed" }),
			}),
		]);
	});

	it.each([
		["claude", "claude"],
		["cursor", "cursor"],
	])(
		"a silent second %s agent makes a report ambiguous",
		async (_, provider) => {
			const { h } = await working();
			h.open(T2);
			h.publish(T2, provider);
			expect((await h.report("waiting")).attribution).toEqual(
				ambiguous("several-agents"),
			);
		},
	);

	it("an agent that left, or one in another worktree, does not count", async () => {
		const { h } = await working();
		h.open(T2);
		h.publish(T2);
		await h.show(EXITED.claude, T2);
		h.open("term-3", "wt-other");
		expect((await h.report("waiting")).attribution).toMatchObject({
			kind: "confirmed",
			terminalSessionId: T1,
		});
	});

	it("an unpublished live terminal makes a report ambiguous", async () => {
		const { h, prompt } = await working();
		h.open(T2);
		expect((await h.report("waiting")).attribution).toEqual(
			ambiguous("unpublished-terminal"),
		);
		h.publish(T2, null, { agentDetected: false });
		// The first call was the earlier report's, whatever became of that.
		h.claude.call(prompt, "waiting");
		expect((await h.report("waiting")).attribution).toMatchObject({
			kind: "confirmed",
		});
	});

	it("a report from an agent outside the app is ambiguous", async () => {
		const h = await running();
		await h.show(WORKING.claude);
		h.claude.prompt();
		h.service.noteReportedEvent({
			type: "mcp",
			ts: h.clock.now(),
			worktreeId: WORKTREE,
			state: "ready",
		});
		await h.advance(1_890);
		expect(h.of("report")).toEqual([]);
		await h.advance(10);
		expect(h.of("report")[0]!.attribution).toEqual(
			ambiguous("not-in-transcript"),
		);
		expect(h.clock.pendingTimers()).toBe(0);
	});

	it.each([
		[2_000, "confirmed"],
		[2_001, "ambiguous"],
		[62_000, "ambiguous"],
	])("a lookup whose last try is woken at %i ms is %s", async (at, kind) => {
		const h = await running();
		await h.show(WORKING.claude);
		const prompt = h.claude.prompt();
		const ts = h.clock.now();
		h.service.noteReportedEvent({
			type: "mcp",
			ts,
			worktreeId: WORKTREE,
			state: "ready",
		});
		await h.advance(1_890);
		h.claude.call(prompt, "ready", ts);
		h.clock.jumpTo(ts + at);
		await h.settle();
		expect(h.of("report").map((r) => r.attribution.kind)).toEqual([kind]);
	});

	it.each([
		[
			"no-agent",
			async () => {
				const h = shadow();
				h.open();
				h.publish(T1, null, { agentDetected: false });
				return h;
			},
		],
		["unbound", async () => (await working("waiting", { bound: false })).h],
		[
			"unbound",
			async () => {
				const h = shadow();
				h.open();
				h.publish(T1, "cursor");
				return h;
			},
		],
		["no-open-turn", () => running()],
	])("a report is %s without waiting", async (reason, arrange) => {
		const h = await arrange();
		h.service.noteReportedEvent({
			type: "mcp",
			ts: h.clock.now(),
			worktreeId: WORKTREE,
			state: "waiting",
		});
		await h.settle();
		expect(h.of("report").map((r) => r.attribution)).toEqual([
			ambiguous(reason),
		]);
	});

	describe("reports close together", () => {
		const send = (h: Shadow, state: string) =>
			h.service.noteReportedEvent({
				type: "mcp",
				ts: h.clock.now(),
				worktreeId: WORKTREE,
				state,
			});
		const kinds = (h: Shadow) => h.of("report").map((r) => r.attribution.kind);

		it("two equal reports do not share one status call", async () => {
			const { h, prompt } = await working();
			send(h, "waiting");
			send(h, "waiting");
			await h.advance(5_000);
			expect(kinds(h)).toEqual(["confirmed", "ambiguous"]);
			h.claude.call(prompt, "waiting");
			send(h, "waiting");
			await h.advance(500);
			expect(kinds(h)).toEqual(["confirmed", "ambiguous", "confirmed"]);
		});

		describe.each([
			["of one state", "ready", "ready"],
			["of two states", "active", "ready"],
		])("two %s", (_, first, second) => {
			/** Two reports of one turn, `apart` ms after each other. */
			async function two(apart: number) {
				const h = await running();
				await h.show(WORKING.claude);
				const prompt = h.claude.prompt();
				const at = h.clock.now();
				send(h, first);
				await h.advance(apart);
				send(h, second);
				const calls = () => {
					h.claude.call(prompt, first, at);
					h.claude.call(prompt, second, at + apart);
				};
				return { h, prompt, at, calls };
			}

			it.each([100, 700, 1_700])(
				"%i ms apart are both confirmed, in their order",
				async (apart) => {
					const { h, at, calls } = await two(apart);
					// Seen first by the later report's next try.
					await h.advance(Math.max(0, 300 - apart));
					calls();
					await h.advance(500);
					expect(h.of("report")).toMatchObject([
						{ ts: at, state: first, attribution: { kind: "confirmed" } },
						{
							ts: at + apart,
							state: second,
							attribution: { kind: "confirmed" },
						},
					]);
				},
			);

			it("the later one is compared with the turn's end", async () => {
				const { h, prompt, calls } = await two(100);
				await h.advance(200);
				calls();
				await h.advance(500);
				h.claude.reply(prompt, DONE);
				await h.show(IDLE.claude);
				expect(h.latest()).toMatchObject({ state: "ready" });
				// Only while the turn went on.
				expect(h.snapshots("disagreement")).toHaveLength(1);
			});

			it("without a call each is given up two seconds after it arrived", async () => {
				const { h, at, calls } = await two(100);
				await h.advance(1_790);
				expect(kinds(h)).toEqual([]);
				await h.advance(10);
				expect(kinds(h)).toEqual(["ambiguous"]);
				await h.advance(100);
				expect(h.clock.now()).toBe(at + 2_000);
				expect(kinds(h)).toEqual(["ambiguous", "ambiguous"]);
				calls();
				await h.advance(5_000);
				expect(kinds(h)).toHaveLength(2);
			});
		});
	});

	it.each([
		[
			"a rebinding",
			(h: Shadow) =>
				h.register(T1, "claude", {
					resumeCommand: "claude --resume 99999999-9999-4999-8999-999999999999",
				}),
		],
		[
			"a duplicate claim",
			(h: Shadow) => {
				h.open(T2);
				h.publish(T2);
				h.register(T2);
			},
		],
		["the terminal's exit", (h: Shadow) => h.exit()],
	])("%s during the lookup leaves the report unbound", async (_, happen) => {
		const h = await running();
		await h.show(WORKING.claude);
		h.claude.prompt();
		h.service.noteReportedEvent({
			type: "mcp",
			ts: h.clock.now(),
			worktreeId: WORKTREE,
			state: "ready",
		});
		await h.advance(300);
		happen(h);
		await h.advance(2_500);
		expect(h.of("report").map((r) => r.attribution)).toEqual([
			ambiguous("unbound"),
		]);
	});

	it("a disagreement uses only confirmed reports of the same generation and turn", async () => {
		const { h, prompt } = await working("ready");
		// Not in the transcript, so it proves nothing about this terminal.
		await h.report("failed");
		expect(h.snapshots("disagreement")).toEqual([]);
		h.claude.reply(prompt, DONE);
		await h.show(IDLE.claude);
		await h.show(WORKING.claude);
		await h.report("failed");
		const next = h.claude.prompt();
		h.claude.call(next, "active");
		expect((await h.report("active")).attribution).toMatchObject({ turn: 2 });
		expect(h.snapshots("disagreement")).toEqual([]);
		h.claude.reply(next, QUESTION);
		await h.show(IDLE.claude);
		expect(h.snapshots("disagreement")).toHaveLength(1);
	});

	it("a report confirmed before the turn end is compared with the end", async () => {
		const { h, prompt } = await working("ready");
		await h.report("ready");
		expect(h.snapshots("disagreement")).toHaveLength(1);
		h.claude.reply(prompt, DONE);
		await h.show(IDLE.claude);
		expect(h.snapshots("disagreement")).toHaveLength(1);
	});
});

/** Lets every reply read run out of tries. */
const giveUp = (h: Shadow) => h.advance(3_000);

/** T2 claims T1's conversation, works a turn that asks a question, and leaves. */
async function intrude(
	h: Shadow,
	end = (p: string) => h.claude.reply(p, QUESTION),
) {
	h.open(T2);
	h.publish(T2);
	h.register(T2);
	await h.show(WORKING.claude, T2);
	end(h.claude.prompt());
	await h.show(IDLE.claude, T2);
	h.exit(T2);
}

const DUPLICATE = { state: "unknown", rule: "reply.duplicate-claim" };

describe("AttentionShadowService shared conversation", () => {
	it.each([
		["a reply", "question"],
		["an API error", "error"],
	])("an open turn never takes %s of a terminal that left", async (_, kind) => {
		const h = await running();
		await h.show(WORKING.claude);
		h.claude.prompt();
		await intrude(
			h,
			kind === "error" ? (p) => h.claude.apiError(p) : undefined,
		);
		await h.show(IDLE.claude);
		expect(h.latest()).toMatchObject(DUPLICATE);
	});

	it("an ended turn is not verified again from a terminal that left", async () => {
		const h = await running();
		await turn(h);
		await h.show(PICKER.claude);
		await h.advance(11_000);
		await intrude(h);
		await h.show(IDLE.claude);
		expect(h.latest()).toMatchObject(DUPLICATE);
	});

	it("an ended turn whose verdict was withdrawn stays unread", async () => {
		const h = await running();
		await turn(h);
		h.open(T2);
		h.publish(T2);
		h.register(T2);
		h.exit(T2);
		await h.advance(1_000);
		expect(h.latest()).toMatchObject(DUPLICATE);
	});

	it("a terminal that leaves by registering another conversation marks the shared one", async () => {
		const h = await running();
		h.open(T2);
		h.publish(T2);
		h.register(T2);
		await h.show(WORKING.claude);
		h.claude.reply(h.claude.prompt(), DONE);
		h.register(T2, "claude", {
			resumeCommand: `claude --resume ${OTHER_ID}`,
		});
		await h.show(IDLE.claude);
		expect(h.latest()).toMatchObject(DUPLICATE);
	});

	it("a call made while two claimed answers no later report", async () => {
		const h = await running();
		await intrude(h, (p) => h.claude.call(p, "waiting"));
		await h.show(WORKING.claude);
		expect((await h.report("waiting")).attribution).toEqual(
			ambiguous("not-in-transcript"),
		);
	});

	it.each([
		[2_000, { state: "ready" }],
		[2_001, { state: "unknown", rule: "reply.read-timeout" }],
	])(
		"%i ms after the end the second look at an own reply gives %j",
		async (late, verdict) => {
			const h = await running();
			await intrude(h);
			await h.show(WORKING.claude);
			h.claude.reply(h.claude.prompt(), DONE);
			reads.meanwhile = () => h.clock.jumpTo(h.clock.now() + late);
			await h.show(IDLE.claude);
			expect(h.latest()).toMatchObject(verdict);
		},
	);

	it("an own reply still being written is read again, not discarded", async () => {
		const h = await running();
		await intrude(h);
		await h.show(WORKING.claude);
		h.claude.reply(h.claude.prompt(), DONE);
		// A half line after the first read, completed after the second.
		reads.meanwhile = () => {
			appendFileSync(h.claude.file, '{"type":');
			reads.meanwhile = () => appendFileSync(h.claude.file, '"later"}\n');
		};
		await h.show(IDLE.claude);
		expect(h.latest()).toMatchObject({ state: "ready" });
	});

	it.each<[string, string, object]>([
		["a reply", "reply", { state: "ready" }],
		["an API error", "error", { rule: "reply.api-error" }],
	])(
		"%s written late is read, not what the other terminal left",
		async (_, kind, own) => {
			const h = await running();
			await intrude(h);
			await h.show(WORKING.claude);
			const during = h.clock.now();
			reads.meanwhile = () => {
				const prompt = h.claude.prompt("Go.", during);
				if (kind === "error") h.claude.apiError(prompt, during);
				else h.claude.reply(prompt, DONE, {}, during);
			};
			await h.show(IDLE.claude);
			expect(h.latest()).toMatchObject(own);
		},
	);

	it.each([
		["a reply", "reply"],
		["an API error", "error"],
	])(
		"%s is discarded when another terminal came and went during the reads",
		async (_, kind) => {
			for (const read of [1, 2]) {
				const h = await running();
				// Makes the second read necessary.
				if (read === 2) await intrude(h);
				await h.show(WORKING.claude);
				const prompt = h.claude.prompt();
				if (kind === "error") h.claude.apiError(prompt);
				else h.claude.reply(prompt, DONE);
				const visit = () => {
					h.open(T2);
					h.publish(T2);
					h.register(T2);
					h.exit(T2);
				};
				reads.meanwhile =
					read === 1
						? visit
						: () => {
								reads.meanwhile = visit;
							};
				await h.show(IDLE.claude);
				expect(h.latest(), `read ${read}`).toMatchObject(DUPLICATE);
			}
		},
	);

	it("a turn begun while two claimed stays unread; a later one is read", async () => {
		const h = await running();
		h.open(T2);
		h.publish(T2);
		h.register(T2);
		await h.show(WORKING.claude);
		h.claude.reply(h.claude.prompt(), DONE);
		h.exit(T2);
		await h.show(IDLE.claude);
		expect(h.latest()).toMatchObject(DUPLICATE);
		expect(await turn(h)).toMatchObject({ state: "ready" });
	});

	it("a report on a shared turn is unbound until a later turn", async () => {
		const h = await running();
		await h.show(WORKING.claude);
		h.claude.prompt();
		await intrude(h, (p) => h.claude.call(p, "waiting"));
		expect((await h.report("waiting")).attribution).toEqual(
			ambiguous("unbound"),
		);
		await h.show(IDLE.claude);
		await h.show(WORKING.claude);
		h.claude.call(h.claude.prompt(), "waiting");
		expect((await h.report("waiting")).attribution).toMatchObject({
			kind: "confirmed",
		});
	});

	it("a claim shared and left during a lookup leaves the report unbound", async () => {
		const h = await running();
		await h.show(WORKING.claude);
		const prompt = h.claude.prompt();
		const report = h.report("ready");
		h.open(T2);
		h.publish(T2);
		h.register(T2);
		h.exit(T2);
		h.claude.call(prompt, "ready");
		expect((await report).attribution).toEqual(ambiguous("unbound"));
	});

	it("a claim shared during a read discards the reply", async () => {
		const h = await running();
		h.open(T2);
		h.publish(T2);
		await h.show(WORKING.claude);
		h.claude.reply(h.claude.prompt(), DONE);
		reads.meanwhile = () => h.register(T2);
		await h.show(IDLE.claude);
		expect(h.latest()).toMatchObject(DUPLICATE);
	});

	it("an API error verdict is withdrawn too", async () => {
		const h = await running();
		await h.show(WORKING.claude);
		h.claude.apiError(h.claude.prompt());
		await h.show(IDLE.claude);
		expect(h.latest()).toMatchObject({ rule: "reply.api-error" });
		h.open(T2);
		h.publish(T2);
		h.register(T2);
		expect(h.latest()).toMatchObject({ rule: "conversation.rebound" });
	});

	it("a screen exit releases the claim for another terminal", async () => {
		const h = await running();
		await h.show(EXITED.claude);
		h.open(T2);
		h.publish(T2);
		h.register(T2);
		await h.advance(500);
		expect(await turn(h, DONE, T2)).toMatchObject({ state: "ready" });
	});

	/** T2 names T1's conversation, and the app has not said what runs there. */
	const NAMED: [string, (h: Shadow) => void][] = [
		["a registration", (h) => h.register(T2)],
		["a launch line", (h) => h.service.noteInput(T2, `${RESUME.claude}\n`)],
	];

	it.each(NAMED)(
		"%s in an unpublished terminal makes the other one abstain",
		async (_, name) => {
			const h = await running();
			expect(await turn(h)).toMatchObject({ state: "ready" });
			h.open(T2);
			name(h);
			expect(h.latest()).toMatchObject({ rule: "conversation.rebound" });
			await h.advance(1_000);
			expect(h.latest()).toMatchObject(DUPLICATE);
			expect(await turn(h)).toMatchObject(DUPLICATE);
		},
	);

	it.each(NAMED)(
		"an open turn never takes a reply of a terminal that %s named and that left unpublished",
		async (_, name) => {
			const h = await running();
			await h.show(WORKING.claude);
			h.claude.prompt();
			h.open(T2);
			name(h);
			h.claude.reply(h.claude.prompt(), QUESTION);
			await h.advance(1_000);
			h.exit(T2);
			await h.show(IDLE.claude);
			expect(h.latest()).toMatchObject(DUPLICATE);
			expect(await turn(h)).toMatchObject({ state: "ready" });
		},
	);

	it.each<[string, (h: Shadow) => void]>([
		["a fresh start", (h) => h.service.noteInput(T2, "claude\n")],
		[
			"a line for another conversation",
			(h) => h.service.noteInput(T2, `claude --resume ${OTHER_ID}\n`),
		],
		["another provider's publication", (h) => h.publish(T2, "codex")],
		["the terminal's exit", (h) => h.exit(T2)],
	])("%s ends an unpublished terminal's claim", async (_, end) => {
		const h = await running();
		h.open(T2);
		h.service.noteInput(T2, `${RESUME.claude}\n`);
		await h.advance(100);
		expect(await turn(h)).toMatchObject(DUPLICATE);
		end(h);
		await h.advance(100);
		expect(await turn(h)).toMatchObject({ state: "ready" });
	});

	it("a claim outlasts the tracker of another provider's agent that left", async () => {
		const h = await running();
		h.open(T2);
		h.publish(T2, "codex");
		await h.show(WORKING.codex, T2);
		await h.show(EXITED.codex, T2);
		h.service.noteInput(T2, `${RESUME.claude}\n`);
		expect(await turn(h)).toMatchObject(DUPLICATE);
		h.publish(T2, null, { agentDetected: false });
		expect(await turn(h)).toMatchObject(DUPLICATE);
		h.publish(T2);
		expect(await turn(h)).toMatchObject(DUPLICATE);
		h.exit(T1);
		expect(await turn(h, DONE, T2)).toMatchObject({ state: "ready" });
	});

	it.each<[string, (h: Shadow) => void, object]>([
		[
			"ends the claim of an agent not seen yet",
			(h) => h.service.noteInput(T2, `${RESUME.claude}\n`),
			{ state: "ready" },
		],
		// It registered, so it is there and the line is a message to it.
		[
			"does not end the claim of one that registered",
			(h) => h.register(T2),
			DUPLICATE,
		],
	])(
		"a line for another provider's conversation %s",
		async (_, claim, verdict) => {
			const h = await running();
			h.open(T2);
			h.publish(T2);
			claim(h);
			h.service.noteInput(T2, `${RESUME.codex}\n`);
			await h.advance(100);
			expect(await turn(h)).toMatchObject(verdict);
		},
	);
});

describe("AttentionShadowService resumed conversation", () => {
	/** A question asked in the conversation while it ran somewhere else. */
	async function askedElsewhere(h: Shadow) {
		await h.advance(500);
		h.claude.reply(h.claude.prompt(), QUESTION);
		await h.advance(500);
	}
	const launch = (h: Shadow) => h.service.noteInput(T1, `${RESUME.claude}\n`);

	it.each<[string, (h: Shadow) => Promise<void>]>([
		[
			"before the publication",
			async (h) => {
				await askedElsewhere(h);
				launch(h);
				h.publish();
			},
		],
		[
			"after the publication",
			async (h) => {
				h.publish();
				await askedElsewhere(h);
				launch(h);
			},
		],
		[
			"after the terminal's own agent left",
			async (h) => {
				h.publish();
				await h.show(WORKING.claude);
				await h.show(EXITED.claude);
				await askedElsewhere(h);
				launch(h);
			},
		],
	])(
		"a launch line %s starts after the turns already there",
		async (_, start) => {
			const h = shadow();
			h.open();
			await start(h);
			await turn2(h);
			await giveUp(h);
			expect(h.latest()).toMatchObject({
				state: "unknown",
				rule: "reply.no-start",
			});
			expect(await turn(h)).toMatchObject({ state: "ready" });
		},
	);

	it("a launch line of another provider starts after the turns already there", async () => {
		const h = await running();
		await h.show(EXITED.claude);
		h.codexReply(QUESTION);
		await h.advance(500);
		h.service.noteInput(T1, `${RESUME.codex}\n`);
		h.publish(T1, "codex");
		await h.show(WORKING.codex);
		await h.show(IDLE.codex);
		await giveUp(h);
		expect(h.latest()).toMatchObject({ rule: "reply.no-start" });
	});

	it.each<[string, (h: Shadow) => unknown]>([
		["left the screen", (h) => h.show(EXITED.claude)],
		["was closed", (h) => h.exit()],
		[
			"took another conversation",
			(h) =>
				h.register(T1, "claude", {
					resumeCommand: `claude --resume ${OTHER_ID}`,
				}),
		],
	])(
		"a registered conversation counts from when the terminal that held it %s",
		async (_, leave) => {
			const h = await running();
			h.open(T2);
			h.publish(T2);
			expect(await turn(h, QUESTION)).toMatchObject({
				state: "conversational-waiting",
			});
			await leave(h);
			await h.advance(500);
			h.register(T2);
			expect(await turn2(h, T2)).toMatchObject(DUPLICATE);
			expect(await turn(h, DONE, T2)).toMatchObject({ state: "ready" });
		},
	);

	it("a terminal that lets go of a conversation and takes it back keeps its turns", async () => {
		const h = await running();
		h.register(T1, "claude", { resumeCommand: `claude --resume ${OTHER_ID}` });
		await h.show(WORKING.claude);
		h.claude.reply(h.claude.prompt(), DONE);
		h.register();
		await h.show(IDLE.claude);
		expect(h.latest()).toMatchObject({ state: "ready" });
	});

	it("a registration during a turn does not cut off that turn's start", async () => {
		const h = await running({ bound: false });
		await h.show(WORKING.claude);
		h.claude.reply(h.claude.prompt(), DONE);
		await h.advance(500);
		h.register();
		await h.show(IDLE.claude);
		expect(h.latest()).toMatchObject({ state: "ready" });
	});
});

describe("AttentionShadowService report age", () => {
	it("a call answers no report that follows one of the same state", async () => {
		const { h } = await working("active", { bound: false });
		expect((await h.report("active")).attribution).toEqual(
			ambiguous("unbound"),
		);
		h.register();
		expect((await h.report("active")).attribution).toEqual(
			ambiguous("not-in-transcript"),
		);
	});

	it.each([
		[5_000, "confirmed"],
		[5_001, "ambiguous"],
	])("a call %i ms before its report is %s", async (age, kind) => {
		const { h } = await working("ready");
		h.clock.advanceTo(h.clock.now() + age);
		expect((await h.report("ready")).attribution.kind).toBe(kind);
	});

	it("a call confirms one report however the conversation moves", async () => {
		const h = await running();
		h.open(T2, "wt-2");
		h.publish(T2);
		await h.show(WORKING.claude, T2);
		await h.show(WORKING.claude);
		h.claude.call(h.claude.prompt(), "ready");
		h.service.noteReportedEvent({
			type: "mcp",
			ts: h.clock.now(),
			worktreeId: WORKTREE,
			state: "ready",
		});
		await h.settle();
		h.exit(T1);
		h.register(T2, "claude", { worktreeId: "wt-2" });
		expect((await h.report("ready", "wt-2")).attribution).toEqual(
			ambiguous("unbound"),
		);
		expect(h.of("report")[0]!.attribution.kind).toBe("confirmed");
	});

	it.each([
		["state", "active", WORKTREE],
		["worktree", "waiting", "wt-2"],
	])(
		"an earlier report of another %s does not age a call",
		async (_, state, worktreeId) => {
			const { h, prompt } = await working("waiting");
			h.claude.call(prompt, "active");
			h.open(T2, "wt-2");
			h.publish(T2);
			await h.report(state, worktreeId);
			expect((await h.report("waiting")).attribution).toMatchObject({
				kind: "confirmed",
			});
		},
	);

	it("a call from before the turn's window is not taken", async () => {
		const h = await running();
		h.claude.call(h.claude.prompt(), "ready");
		await h.show(IDLE.claude);
		await h.show(WORKING.claude);
		expect((await h.report("ready")).attribution).toEqual(
			ambiguous("not-in-transcript"),
		);
	});
});

describe("AttentionShadowService trackers in one terminal", () => {
	it.each([
		["the agent is no longer detected", "claude", false],
		["another provider is published", "cursor", true],
	])(
		"closes the candidate when %s, and counts on",
		async (_, provider, agentDetected) => {
			const h = await running();
			await h.show(WORKING.claude);
			h.publish(T1, provider, { agentDetected });
			expect(h.latest()).toMatchObject({
				state: "unknown",
				rule: "tracking.ended",
				generation: 1,
				turn: 1,
				provider: "claude",
			});
			h.publish();
			await h.show(APPROVAL.claude);
			await h.show(WORKING.claude);
			expect(h.latest()).toMatchObject({ generation: 2, turn: 1 });
		},
	);

	it("a tracker's window starts with the terminal, not the publication", async () => {
		const h = shadow();
		h.open();
		await h.advance(500);
		h.claude.reply(h.claude.prompt(), DONE);
		await h.advance(500);
		h.publish();
		h.register();
		expect(await turn2(h)).toMatchObject({ state: "ready" });
	});

	it.each([
		["after", "ready", "intent."],
		["before", "unknown", "reply.no-start"],
	])(
		"a replacement reads a turn begun %s the last exit as %s",
		async (when, state, rule) => {
			const h = await running();
			await h.show(WORKING.claude);
			if (when === "before") h.codexReply(DONE);
			await h.advance(500);
			await h.show(EXITED.claude);
			if (when === "after") h.codexReply(DONE);
			await h.advance(500);
			h.register(T1, "codex");
			h.publish(T1, "codex");
			await h.show(WORKING.codex);
			await h.show(IDLE.codex);
			await giveUp(h);
			expect(h.latest()).toMatchObject({
				state,
				rule: expect.stringContaining(rule),
			});
		},
	);

	it("a replacement without a seen exit starts at the switch", async () => {
		const h = await running();
		h.codexReply(DONE);
		await h.advance(500);
		h.publish(T1, "codex");
		h.register(T1, "codex");
		await h.show(WORKING.codex);
		await h.show(IDLE.codex);
		await giveUp(h);
		expect(h.latest()).toMatchObject({ rule: "reply.no-start" });
	});

	it("a replacement never starts at an older agent's exit", async () => {
		const h = await running();
		await h.show(EXITED.claude);
		h.publish(T1, "codex");
		await h.advance(500);
		h.claude.reply(h.claude.prompt(), DONE);
		await h.advance(500);
		h.publish();
		h.register();
		await turn2(h);
		await giveUp(h);
		expect(h.latest()).toMatchObject({ rule: "reply.no-start" });
	});

	it("an agent that came back after leaving was not seen to leave", async () => {
		const h = await running();
		await h.show(EXITED.claude);
		await h.show(WORKING.claude);
		h.codexReply(DONE);
		await h.advance(500);
		h.publish(T1, "codex");
		h.register(T1, "codex");
		await h.show(WORKING.codex);
		await h.show(IDLE.codex);
		await giveUp(h);
		expect(h.latest()).toMatchObject({ rule: "reply.no-start" });
	});

	it("an agent seen again after an exit is running again", async () => {
		const h = await running();
		await h.show(EXITED.claude);
		await h.show(WORKING.claude);
		h.service.noteInput(T1, `${RESUME.claude}\n`);
		h.claude.call(h.claude.prompt(), "ready");
		expect((await h.report("ready")).attribution).toEqual(ambiguous("unbound"));
		h.register();
		h.claude.call(h.claude.prompt(), "waiting");
		expect((await h.report("waiting")).attribution).toMatchObject({
			kind: "confirmed",
		});
	});

	it("a waiting line binds no other provider's agent", async () => {
		const h = shadow();
		h.open();
		h.service.noteInput(T1, `${RESUME.codex}\n`);
		h.publish();
		await h.show(WORKING.claude);
		h.register();
		await h.advance(500);
		expect(h.candidates().map((c) => c.rule)).not.toContain(
			"conversation.rebound",
		);
	});

	it("an exit drops a waiting line", async () => {
		const h = await running({ bound: false });
		await h.show(EXITED.claude);
		h.service.noteInput(T1, `${RESUME.codex}\n`);
		await h.show(WORKING.claude);
		await h.show(EXITED.claude);
		h.publish(T1, "codex");
		await h.show(WORKING.codex);
		h.codexReply(DONE);
		await h.show(IDLE.codex);
		expect(h.latest()).toMatchObject(UNBOUND);
	});

	it("only a wake more than 1,000 ms late is a gap", async () => {
		const h = await running();
		for (const late of [1_000, 1_001]) {
			h.write(T1, "more");
			await h.settle();
			h.clock.jumpTo(h.clock.now() + 100 + late);
			await h.settle();
		}
		expect(h.of("gap")).toEqual([
			expect.objectContaining({ kind: "late-wake", lateMs: 1_001 }),
		]);
	});
});

describe("AttentionShadowService disagreement scope", () => {
	it.each([
		["turn", IDLE.claude],
		["generation", EXITED.claude],
	])("a report says nothing about a later %s", async (_, end) => {
		const { h } = await working("active");
		expect((await h.report("active")).attribution.kind).toBe("confirmed");
		await h.show(end);
		await h.show(WORKING.claude);
		await h.show(APPROVAL.claude);
		expect(h.latest()).toMatchObject({
			state: "explicit-waiting",
			turn: end === IDLE.claude ? 2 : 1,
		});
		expect(h.snapshots("disagreement")).toEqual([]);
	});
});

describe("AttentionShadowService safety", () => {
	it("diagnostics never receive screen or transcript text", async () => {
		const spies = (["log", "info", "warn", "error", "debug"] as const).map(
			(level) => vi.spyOn(console, level),
		);
		const { h, prompt } = await working("ready");
		h.claude.reply(prompt, QUESTION);
		await h.show(IDLE.claude);
		await h.report("ready");
		h.store.append = () => {
			throw new Error(QUESTION);
		};
		await h.show(APPROVAL.claude);
		h.exit();
		h.service.dispose();
		for (const spy of spies) expect(spy).not.toHaveBeenCalled();
	});

	it("leaves no mark on a terminal it no longer watches", async () => {
		const ENDS: [string, (h: Shadow) => void][] = [
			["the terminal", (h) => h.exit()],
			["the shadow", (h) => h.service.dispose()],
		];
		for (const [name, end] of ENDS) {
			const h = await running();
			const mirror = h.mirrors.get(T1) as unknown as {
				term: { markers: readonly unknown[] };
			};
			await h.show(below(EXITED.claude, IDLE.claude));
			expect(mirror.term.markers.length, name).toBeGreaterThan(0);
			end(h);
			expect(mirror.term.markers.length, name).toBe(0);
		}
	});

	it("after dispose nothing is recorded and no timer is left", async () => {
		const h = await running();
		await h.show(WORKING.claude);
		h.claude.prompt();
		h.service.noteReportedEvent({
			type: "mcp",
			ts: h.clock.now(),
			worktreeId: WORKTREE,
			state: "ready",
		});
		h.write(T1, drawing(APPROVAL.claude));
		await h.advance(20);
		const written = h.records.length;
		// The report's lookup is between two tries.
		expect(h.clock.pendingTimers()).toBeGreaterThan(0);
		h.service.dispose();
		h.service.dispose();
		// Read at once: later, a timer left behind would have run out.
		expect(h.clock.pendingTimers()).toBe(0);
		h.publish();
		h.register();
		h.write(T1, "more");
		h.service.noteReportedEvent({
			type: "resolution",
			ts: h.clock.now(),
			worktreeId: WORKTREE,
			after: null,
		});
		await h.advance(5_000);
		expect(h.records).toHaveLength(written);
		expect(h.clock.pendingTimers()).toBe(0);
		expect(h.stop).toHaveBeenCalledTimes(1);
	});

	it.each(["store", "mirror", "drained", "source"])(
		"no public method throws when the %s does",
		async (broken) => {
			const h = await running();
			await h.show(WORKING.claude);
			const boom = () => {
				throw new Error("boom");
			};
			if (broken === "store") {
				h.store.append = boom;
				h.stop.mockImplementation(boom);
			}
			if (broken === "mirror") h.source.getMirror = boom;
			if (broken === "drained") {
				h.mirrors.get(T1)!.drained = () => Promise.reject(new Error("boom"));
			}
			if (broken === "source") h.source.listSessions = boom;
			const calls = [
				() => h.service.noteTerminalCreated(T2),
				() => h.publish(),
				() => h.service.noteActivity(T1),
				() => h.service.noteInput(T1, `${RESUME.claude}\n`),
				() => h.register(),
				() =>
					h.service.noteReportedEvent({
						type: "mcp",
						ts: h.clock.now(),
						worktreeId: WORKTREE,
						state: "ready",
					}),
				() =>
					h.service.noteReportedEvent({
						type: "resolution",
						ts: h.clock.now(),
						worktreeId: WORKTREE,
						after: null,
					}),
			];
			for (const call of calls) expect(call).not.toThrow();
			h.clock.advanceTo(h.clock.now() + 3_000);
			await new Promise((resolve) => setImmediate(resolve));
			expect(() => h.service.noteTerminalExit(T1)).not.toThrow();
			expect(() => h.service.dispose()).not.toThrow();
		},
	);

	it("works without terminals attached", () => {
		const service = new AttentionShadowService({
			store: { append: () => {}, stop: () => {} },
			home: "/nowhere",
		});
		expect(() => {
			service.noteTerminalCreated(T1);
			service.noteActivity(T1);
			service.noteTerminalExit(T1);
			service.dispose();
		}).not.toThrow();
	});

	it("the service exposes no way to reach live attention", () => {
		const file = "services/attention/shadow/shadow-service.ts";
		const source = readFileSync(`${ROOT}/${file}`, "utf8");
		expect(importsOf(source, file).join()).not.toMatch(
			/bridge|electron|ipc|settings|xbp|plugins/,
		);
	});
});
