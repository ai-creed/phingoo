// @vitest-environment node
import { execFileSync } from "node:child_process";
import {
	appendFileSync,
	chmodSync,
	mkdirSync,
	readFileSync,
	rmSync,
	truncateSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import {
	discoverConversations,
	historyErrors,
	historyScore,
	historySplit,
	loadExamples,
	MAX_TRANSCRIPT_BYTES,
	readHistory,
} from "../../../../scripts/attention-eval/lib/history";
import { readSplit } from "../../../../scripts/attention-eval/lib/split";
import {
	claude,
	claudeFile,
	claudeText,
	codex,
	codexFile,
	codexFork,
	codexText,
	forked,
	hash,
	makeHome,
	startedBy,
	type Turn,
	uuid,
	write,
} from "./make-home";

// A file listed and then gone before it could be looked at.
vi.mock("node:fs/promises", async (importOriginal) => {
	const fs = await importOriginal<typeof import("node:fs/promises")>();
	return {
		...fs,
		stat: async (path: string) => {
			if (!path.includes("vanishes")) return fs.stat(path);
			throw Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
		},
	};
});

const DONE = "All tests passed. The fix is done.";
const ASKS = "Which database should the migration target?";
const UNCLEAR = "The zebra is here.";

const discover = (
	home: string,
	provider: "claude" | "codex",
	limit = 200,
	endedBeforeMs = Date.now(),
) => discoverConversations(home, provider, { limit, endedBeforeMs });

/** A split with every given conversation on the named side. */
function splitFile(
	home: string,
	sides: { tuning?: string[]; evaluation?: string[] },
): string {
	const file = join(home, "split.json");
	writeFileSync(
		file,
		JSON.stringify({
			seed: 3,
			createdAt: new Date().toISOString(),
			tuning: [],
			evaluation: [],
			...sides,
		}),
	);
	return file;
}

async function score(home: string, file: string) {
	const out = join(home, "out");
	const { markdown, input, scores } = await historyScore({ home, file, out });
	expect(readFileSync(join(out, "report.md"), "utf8")).toBe(markdown);
	return { markdown, input, scores };
}

describe("loadExamples", () => {
	it("reads one example per completed reply", async () => {
		const home = makeHome();
		claude(home, uuid(1), [
			{ reply: DONE, report: ["active", "ready"] },
			{},
			{ reply: ASKS },
		]);

		expect(await loadExamples(home, "claude", [uuid(1)])).toEqual([
			{
				caseId: `claude-${hash(uuid(1))}-t1`,
				provider: "claude",
				conversationId: uuid(1),
				turn: 1,
				request: "request 0",
				reply: DONE,
				cliVersion: "2.1.358",
				selfReport: "ready",
			},
			expect.objectContaining({ turn: 3, reply: ASKS, selfReport: null }),
		]);
	});

	it("reads a Codex rollout by the parser's rules", async () => {
		const home = makeHome();
		codex(home, uuid(2), [{ reply: DONE, report: "waiting" }, {}]);

		expect(await loadExamples(home, "codex", [uuid(2)])).toEqual([
			{
				caseId: `codex-${hash(uuid(2))}-t1`,
				provider: "codex",
				conversationId: uuid(2),
				turn: 1,
				request: "request 0",
				reply: DONE,
				cliVersion: "0.179.0",
				selfReport: "waiting",
			},
		]);
	});

	it("case ids do not reveal text", async () => {
		const home = makeHome();
		claude(home, uuid(1), [{ reply: DONE }]);
		codex(home, uuid(2), [{ reply: DONE }]);

		for (const [provider, id] of [
			["claude", uuid(1)],
			["codex", uuid(2)],
		] as const) {
			const [example] = await loadExamples(home, provider, [id]);
			expect(example.caseId).toMatch(/^(claude|codex)-[0-9a-f]{12}-t\d+$/);
		}
	});
});

describe("discoverConversations", () => {
	it("takes the most recent conversations with a reply of their own", async () => {
		const home = makeHome();
		claude(home, uuid(1), [{ reply: DONE }], 1_000);
		claude(home, uuid(2), [{ reply: DONE }], 2_000);
		claude(home, uuid(3), [{}], 3_000);

		expect(await discover(home, "claude", 1)).toEqual({
			conversations: [uuid(2)],
			leftOut: { "no completed reply": 1 },
			together: [],
		});
		expect((await discover(home, "claude")).conversations).toEqual([
			uuid(2),
			uuid(1),
		]);
	});

	it("leaves out what it cannot read as a conversation, and counts it", async () => {
		const home = makeHome();
		claude(home, uuid(1), [{ reply: DONE }]);
		// Another conversation's records under this name.
		write(claudeFile(home, uuid(2)), claudeText(uuid(9), [{ reply: DONE }]));
		const large = claudeFile(home, uuid(3));
		write(large, "");
		truncateSync(large, MAX_TRANSCRIPT_BYTES + 1);
		const subagent = join(
			home,
			".claude/projects/-repo",
			uuid(1),
			"subagents",
			`${uuid(4)}.jsonl`,
		);
		write(subagent, claudeText(uuid(4), [{ reply: DONE }]));

		expect(await discover(home, "claude")).toEqual({
			conversations: [uuid(1)],
			leftOut: { "identity not verified": 1, "over the size limit": 1 },
			together: [],
		});
	});

	it("leaves out subagent, copied and unverified rollouts", async () => {
		const home = makeHome();
		codex(home, uuid(1), [{ reply: DONE }]);
		write(
			codexFile(home, uuid(2)),
			codexText(uuid(2), [{ reply: DONE }], { thread_source: "subagent" }),
		);
		write(codexFile(home, uuid(3)), codexText(uuid(9), [{ reply: DONE }]));
		// Every turn here was copied from a parent rollout.
		write(
			codexFile(home, uuid(4)),
			codexText(uuid(4), []) +
				`${JSON.stringify({
					timestamp: new Date().toISOString(),
					type: "event_msg",
					payload: {
						type: "task_complete",
						turn_id: "p",
						completed_at: 1_000,
						last_agent_message: DONE,
					},
				})}\n`,
		);

		expect(await discover(home, "codex")).toEqual({
			conversations: [uuid(1)],
			leftOut: {
				"identity not verified": 1,
				"no completed reply": 1,
				"subagent transcript": 1,
			},
			together: [],
		});
	});

	it("finds nothing in a home without transcripts", async () => {
		expect(await discover(makeHome(), "claude")).toEqual({
			conversations: [],
			leftOut: {},
			together: [],
		});
	});
});

describe("files that cannot be read", () => {
	const turns = [{ reply: DONE }];

	it("counts a transcript that vanishes before it is looked at", async () => {
		const home = makeHome();
		claude(home, uuid(1), turns);
		write(
			join(home, ".claude/projects/-vanishes", `${uuid(2)}.jsonl`),
			claudeText(uuid(2), turns),
		);

		expect(await discover(home, "claude")).toEqual({
			conversations: [uuid(1)],
			leftOut: { unreadable: 1 },
			together: [],
		});
		const read = await readHistory(home, "claude", [uuid(1), uuid(2)]);
		expect(read.examples).toHaveLength(1);
		expect(read.leftOut).toEqual({ "conversation: unreadable": 1 });
	});

	it("counts an unreadable project folder and goes on", async () => {
		const home = makeHome();
		claude(home, uuid(1), turns);
		const locked = join(home, ".claude/projects/-locked");
		write(join(locked, `${uuid(2)}.jsonl`), claudeText(uuid(2), turns));
		chmodSync(locked, 0o000);
		try {
			expect(await discover(home, "claude")).toEqual({
				conversations: [uuid(1)],
				leftOut: { unreadable: 1 },
				together: [],
			});
			const file = join(home, "split.json");
			const { lines } = await historySplit({ home, file, seed: 1 });
			expect(lines).toContain("claude left out, unreadable: 1");
			expect(lines.join("\n")).not.toContain("-locked");
			const { markdown } = await score(home, file);
			expect(markdown).toContain("| claude | folder: unreadable | 1 |");
			expect(markdown).not.toContain("-locked");
		} finally {
			chmodSync(locked, 0o700);
		}
	});
});

describe("headless runs", () => {
	const turns = [{ reply: DONE }];

	it("leaves out Claude runs that no terminal showed", async () => {
		const home = makeHome();
		claude(home, uuid(1), turns);
		for (const [n, entrypoint] of [
			[2, "sdk-cli"],
			[3, "remote-control"],
			[4, null],
		] as const) {
			write(
				claudeFile(home, uuid(n)),
				startedBy(entrypoint, claudeText(uuid(n), turns)),
			);
		}

		expect(await discover(home, "claude")).toEqual({
			conversations: [uuid(1)],
			leftOut: { headless: 2, "interactivity not recorded": 1 },
			together: [],
		});
	});

	it("counts a resumed Claude conversation turn by turn", async () => {
		const home = makeHome();
		const later = claudeText(
			uuid(1),
			[{ reply: ASKS }],
			Date.UTC(2021, 0, 1),
		).replaceAll(`${uuid(1)}-`, "later-");
		write(
			claudeFile(home, uuid(1)),
			startedBy("sdk-cli", claudeText(uuid(1), turns)) + later,
		);

		const { examples, leftOut } = await readHistory(home, "claude", [uuid(1)]);

		expect(examples.map((e) => [e.turn, e.reply])).toEqual([[2, ASKS]]);
		expect(leftOut).toEqual({ "turn: headless": 1 });
	});

	it("leaves out Codex rollouts that no terminal showed", async () => {
		const home = makeHome();
		codex(home, uuid(1), turns);
		for (const [n, meta] of [
			[2, { source: "exec", originator: "codex_exec" }],
			[3, { source: "vscode", originator: "codex_vscode" }],
			[4, { source: undefined, originator: undefined }],
		] as const) {
			write(codexFile(home, uuid(n)), codexText(uuid(n), turns, meta));
		}

		expect(await discover(home, "codex")).toEqual({
			conversations: [uuid(1)],
			leftOut: { headless: 2, "interactivity not recorded": 1 },
			together: [],
		});
	});
});

describe("copied turns", () => {
	const shared = [{ reply: DONE, report: "ready" }];

	/** uuid(1), and uuid(2) forked from it with one more turn of its own. */
	async function forkedHome() {
		const home = makeHome();
		const original = claudeText(uuid(1), shared);
		write(claudeFile(home, uuid(1)), original);
		await new Promise((resolve) => setTimeout(resolve, 20));
		write(
			claudeFile(home, uuid(2)),
			forked(uuid(1), uuid(2), original) +
				claudeText(uuid(2), [{ reply: ASKS }], Date.UTC(2021, 0, 1)),
		);
		// The original goes on being written after the fork.
		const later = Date.now() / 1000 + 60;
		utimesSync(claudeFile(home, uuid(1)), later, later);
		return home;
	}

	it("counts a copied reply once, where it is original", async () => {
		const home = await forkedHome();

		const { examples, leftOut } = await readHistory(home, "claude", [
			uuid(2),
			uuid(1),
		]);

		expect(examples.map((e) => [e.conversationId, e.reply])).toEqual([
			[uuid(2), ASKS],
			[uuid(1), DONE],
		]);
		expect(leftOut).toEqual({ "turn: copied": 1 });
	});

	it("keeps conversations that share a prompt on one side", async () => {
		const home = await forkedHome();
		for (const n of [3, 4, 5]) claude(home, uuid(n), [{ reply: DONE }]);
		for (let seed = 0; seed < 8; seed++) {
			const file = join(home, `split-${seed}.json`);
			const { split } = await historySplit({ home, file, seed });
			const side = split.evaluation.includes(`claude:${uuid(1)}`)
				? split.evaluation
				: split.tuning;
			expect(side).toContain(`claude:${uuid(2)}`);
		}
	});

	it("neither score nor errors counts a copy twice", async () => {
		const home = await forkedHome();
		const keys = [`claude:${uuid(1)}`, `claude:${uuid(2)}`];

		const { input } = await score(home, splitFile(home, { evaluation: keys }));
		const lines = await historyErrors({
			home,
			file: splitFile(home, { tuning: keys }),
			cli: "claude",
		});

		expect(input.meta.counts["claude replies"]).toBe(2);
		expect(lines[0]).toContain("tuning replies: 2,");
	});

	describe("of a Codex rollout", () => {
		/** uuid(1), and uuid(2) forked from it with one more turn of its own. */
		function forkedRollouts(named?: boolean) {
			const home = makeHome();
			const parent = { id: uuid(1), text: codexText(uuid(1), shared) };
			write(codexFile(home, uuid(1)), parent.text);
			write(
				codexFile(home, uuid(2)),
				codexFork(uuid(2), parent, [{ reply: ASKS }], named),
			);
			return home;
		}
		const read = async (home: string) => {
			const ids = [uuid(1), uuid(2)];
			const { examples, leftOut } = await readHistory(home, "codex", ids);
			const replies = examples.map((e) => [e.conversationId, e.reply]);
			return { replies, leftOut };
		};
		const REPLIES = [
			[uuid(1), DONE],
			[uuid(2), ASKS],
		];

		it("are not the fork's", async () => {
			expect(await read(forkedRollouts())).toEqual({
				replies: REPLIES,
				leftOut: {},
			});
		});

		it("count once where the copy does not say it is a fork", async () => {
			expect(await read(forkedRollouts(false))).toEqual({
				replies: REPLIES,
				leftOut: { "turn: copied": 1 },
			});
		});

		it.each([
			["that names its parent", true],
			["that shares a turn only", false],
		])("keep a copy %s on its parent's side", async (_, named) => {
			const home = forkedRollouts(named);

			expect((await discover(home, "codex")).together).toEqual([
				[uuid(1), uuid(2)],
			]);
		});

		it("keep two forks of one rollout together without it", async () => {
			const home = makeHome();
			const parent = { id: uuid(1), text: codexText(uuid(1), shared) };
			for (const n of [2, 3]) {
				write(
					codexFile(home, uuid(n)),
					codexFork(uuid(n), parent, [{ reply: ASKS }]),
				);
			}

			expect((await discover(home, "codex")).together).toEqual([
				[uuid(2), uuid(3)],
			]);
		});

		it("keep a fork of a fork with the first rollout", async () => {
			const home = forkedRollouts();
			const middle = {
				id: uuid(2),
				text: readFileSync(codexFile(home, uuid(2)), "utf8"),
			};
			rmSync(codexFile(home, uuid(2)));
			write(
				codexFile(home, uuid(3)),
				codexFork(uuid(3), middle, [{ reply: ASKS }]),
			);

			expect((await discover(home, "codex")).together).toEqual([
				[uuid(1), uuid(3)],
			]);
		});
	});
});

describe("history split", () => {
	it("splits both providers' conversations once", async () => {
		const home = makeHome();
		for (const n of [1, 2]) claude(home, uuid(n), [{ reply: DONE }]);
		for (const n of [3, 4]) codex(home, uuid(n), [{ reply: DONE }]);
		const file = join(home, "split.json");

		await historySplit({ home, file, seed: 1 });

		const split = readSplit(file);
		for (const side of [split.tuning, split.evaluation]) {
			expect(side.map((key) => key.split(":")[0]).sort()).toEqual([
				"claude",
				"codex",
			]);
		}
		await expect(historySplit({ home, file, seed: 2 })).rejects.toThrow(
			/already exists/,
		);
	});

	it("warns that a later split is not fresh evidence", async () => {
		const home = makeHome();
		claude(home, uuid(1), [{ reply: DONE }]);

		const { lines } = await historySplit({
			home,
			file: join(home, "second.json"),
			seed: 1,
		});

		expect(lines).toContain(
			"warning: a split made under another file name after tuning is not fresh evidence",
		);
	});

	it("writes no file when there is nothing to split", async () => {
		const home = makeHome();
		const file = join(home, "split.json");

		await expect(historySplit({ home, file, seed: 1 })).rejects.toThrow(
			/no conversations/,
		);
		expect(() => readSplit(file)).toThrow(/no split file/);
	});

	it("refuses a split file or a report inside a Git worktree", async () => {
		const home = makeHome();
		const repo = join(home, "repo");
		mkdirSync(join(repo, ".git"), { recursive: true });
		const inside = join(repo, "split.json");
		const file = splitFile(home, {});

		await expect(historySplit({ home, file: inside, seed: 1 })).rejects.toThrow(
			/Git worktree/,
		);
		await expect(
			historyScore({ home, file: inside, out: join(home, "out") }),
		).rejects.toThrow(/Git worktree/);
		await expect(
			historyScore({ home, file, out: join(repo, "out") }),
		).rejects.toThrow(/Git worktree/);
		await expect(historyErrors({ home, file: inside })).rejects.toThrow(
			/Git worktree/,
		);
	});
});

describe("history score", () => {
	it("refuses to run without the split file", async () => {
		const home = makeHome();

		await expect(
			historyScore({
				home,
				file: join(home, "split.json"),
				out: join(home, "out"),
			}),
		).rejects.toThrow(/no split file/);
	});

	it("scores only the evaluation side", async () => {
		const home = makeHome();
		claude(home, uuid(1), [{ reply: DONE, report: "ready" }]);
		claude(home, uuid(2), [{ reply: DONE, report: "ready" }]);
		const file = splitFile(home, {
			tuning: [`claude:${uuid(1)}`],
			evaluation: [`claude:${uuid(2)}`],
		});

		const { markdown, input } = await score(home, file);

		expect(input.meta.counts["claude replies"]).toBe(1);
		expect(markdown).toContain(hash(uuid(2)));
		expect(markdown).not.toContain(hash(uuid(1)));
		expect(markdown).not.toContain(DONE);
	});

	it("a conversation created after the split is not scored", async () => {
		const home = makeHome();
		claude(home, uuid(1), [{ reply: DONE, report: "ready" }]);
		const file = join(home, "split.json");
		await historySplit({ home, file, seed: 1 });
		// The only conversation is on the evaluation side.
		expect(readSplit(file).evaluation).toEqual([`claude:${uuid(1)}`]);
		claude(home, uuid(2), [{ reply: DONE, report: "ready" }]);
		// The listed conversation also grows a turn that ends after the split.
		appendFileSync(
			claudeFile(home, uuid(1)),
			claudeText(uuid(1), [{ reply: ASKS }], Date.UTC(2100, 0, 1)).replaceAll(
				`${uuid(1)}-`,
				"later-",
			),
		);

		const { markdown, input } = await score(home, file);

		expect(input.meta.counts["claude replies"]).toBe(1);
		expect(markdown).not.toContain(hash(uuid(2)));
	});

	const reports: Turn[] = [
		{ reply: DONE, report: "ready" },
		{ reply: DONE, report: "waiting" },
		{ reply: ASKS, report: "ready" },
		{ reply: ASKS, report: "waiting" },
		{ reply: DONE, report: "active" },
		{ reply: DONE, report: "failed" },
		{ reply: DONE },
	];

	async function scored(turns = reports) {
		const home = makeHome();
		claude(home, uuid(1), turns);
		const result = await score(
			home,
			splitFile(home, { evaluation: [`claude:${uuid(1)}`] }),
		);
		const of = (capability: string) =>
			result.scores.find(
				(r) => r.provider === "claude" && r.capability === capability,
			);
		return { ...result, of };
	}

	it("a bare waiting report counts only in combined waits", async () => {
		const { of, input } = await scored();

		// It says a ready claim is wrong, but names no kind of wait.
		expect(of("ready")?.score).toMatchObject({
			labelled: 2,
			predicted: 2,
			truePositives: 1,
			falsePositives: 1,
			unlabelled: 3,
		});
		expect(of("conversational-waiting")?.score).toMatchObject({
			labelled: 0,
			predicted: 1,
			falsePositives: 1,
			unscoredPredictions: 1,
			uncertain: 2,
			unlabelled: 3,
		});
		expect(of("explicit-waiting")?.score).toMatchObject({
			labelled: 0,
			predicted: 0,
		});
		expect(input.combinedWaits).toMatchObject({
			"claude candidate labelled": 2,
			"claude candidate predicted": 2,
			"claude candidate matched": 1,
			"claude candidate false positives": 1,
			"claude candidate missed": 1,
		});
	});

	it("historical examples carry no latency", async () => {
		const perfect = await scored([{ reply: DONE, report: "ready" }]);

		for (const row of perfect.scores) {
			expect(row.score.p95DelayMs).toBeNull();
			expect(row.score.timedMatches).toBe(0);
			expect(row.outcome).toBe("insufficient evidence");
		}
		expect(perfect.of("ready")?.score).toMatchObject({
			labelled: 1,
			predicted: 1,
			untimedMatches: 1,
		});
		// Proxy labels do not fail a capability either.
		const { scores } = await scored();
		expect(new Set(scores.map((r) => r.outcome))).toEqual(
			new Set(["insufficient evidence"]),
		);
	});

	it("lists conversations and replies, under self-report labels only", async () => {
		const { markdown, scores } = await scored();

		expect(new Set(scores.map((r) => r.labelSource))).toEqual(
			new Set(["self-report"]),
		);
		expect(markdown).toContain(`| claude | ${hash(uuid(1))} | 7 | 2 | 2 | 3 |`);
		expect(markdown).toContain("- claude conversations: 1");
		expect(markdown).toContain("- claude replies: 7");
		expect(markdown).toContain("codex self-report: not recorded");
		expect(markdown).not.toContain("claude self-report: not recorded");
	});

	it("says that right waiting claims cannot be scored", async () => {
		const { markdown } = await scored();

		expect(markdown).toContain(
			"Right claims of conversational waiting cannot be scored from self-reports, so a precision there covers only claims made while the report said something else.",
		);
	});

	it("counts a conversation that has gone since the split", async () => {
		const home = makeHome();
		const { markdown } = await score(
			home,
			splitFile(home, { evaluation: [`codex:${uuid(5)}`] }),
		);

		expect(markdown).toContain("| codex | conversation: not found | 1 |");
	});
});

describe("history errors", () => {
	const agreeing = Array.from({ length: 5 }, () => ({
		reply: DONE,
		report: "ready",
	}));

	function tuned() {
		const home = makeHome();
		claude(home, uuid(1), [
			{ reply: ASKS, report: "ready" },
			{ reply: UNCLEAR, report: "waiting" },
			...agreeing,
			{ reply: UNCLEAR },
		]);
		claude(home, uuid(2), [{ reply: ASKS, report: "ready" }]);
		codex(home, uuid(3), [{ reply: ASKS, report: "ready" }]);
		const file = splitFile(home, {
			tuning: [`claude:${uuid(1)}`, `codex:${uuid(3)}`],
			evaluation: [`claude:${uuid(2)}`],
		});
		return { home, file };
	}

	it("error analysis reads only the tuning split", async () => {
		const output = (await historyErrors(tuned())).join("\n");

		expect(output).toContain(`claude-${hash(uuid(1))}-t1`);
		expect(output).toContain(`codex-${hash(uuid(3))}-t1`);
		expect(output).not.toContain(hash(uuid(2)));
		for (const text of [DONE, ASKS, UNCLEAR, "request"]) {
			expect(output).not.toContain(text);
		}
	});

	it("samples agreements as well as disagreements", async () => {
		const o = { ...tuned(), cli: "claude" as const };
		const output = await historyErrors(o);
		const of = (kind: string) =>
			output.filter((line) => line.includes(` ${kind} `));

		expect(of("disagree")).toEqual([
			`claude-${hash(uuid(1))}-t1 disagree verdict=waiting rule=intent.question self-report=ready`,
			`claude-${hash(uuid(1))}-t2 disagree verdict=unknown rule=intent.no-completion self-report=waiting`,
		]);
		expect(of("agree")).toHaveLength(5);
		expect(await historyErrors(o)).toEqual(output);
	});

	it.each([
		[14, 10],
		[3, 3],
	])(
		"samples ten agreements of %i when little disagrees",
		async (agreements, sampled) => {
			const home = makeHome();
			claude(
				home,
				uuid(1),
				Array.from({ length: agreements }, () => ({
					reply: DONE,
					report: "ready",
				})),
			);
			const lines = await historyErrors({
				home,
				file: splitFile(home, { tuning: [`claude:${uuid(1)}`] }),
				cli: "claude",
			});

			expect(lines.filter((l) => l.includes(" agree "))).toHaveLength(sampled);
		},
	);

	it("shows Claude reply text only when asked", async () => {
		const o = tuned();
		const output = (
			await historyErrors({ ...o, cli: "claude", showText: true })
		).join("\n");

		expect(output).toContain(`  | ${ASKS}`);
		expect(output).not.toContain("request");
		for (const cli of ["codex", undefined] as const) {
			await expect(
				historyErrors({ ...o, cli, showText: true }),
			).rejects.toThrow(/Codex reply text may only go to Codex/);
		}
	});
});

describe("attention:eval history", () => {
	it("runs the three commands against the given home", () => {
		const home = makeHome();
		claude(home, uuid(1), [{ reply: DONE, report: "ready" }]);
		claude(home, uuid(2), [{ reply: DONE, report: "ready" }]);
		const file = join(home, "split.json");
		const run = (...args: string[]) =>
			execFileSync(
				"node_modules/.bin/tsx",
				[
					"--tsconfig",
					"scripts/tsconfig.tsx.json",
					"scripts/attention-eval/cli.ts",
					"history",
					...args,
				],
				{ encoding: "utf8", stdio: "pipe" },
			);
		const common = ["--home", home, "--file", file];

		expect(run("split", ...common, "--seed", "4")).toContain(
			"claude: 2 conversations",
		);
		expect(run("score", ...common, "--out", join(home, "out"))).toContain(
			join(home, "out", "report.md"),
		);
		expect(run("errors", ...common)).toContain("disagreements: 0");
		expect(() => run("split", ...common, "--seed", "4")).toThrow(
			/already exists/,
		);
		expect(() => run("split", ...common)).toThrow(/usage/);
		expect(() => run("split", ...common)).toThrow(/not fresh evidence/);
	}, 60_000);
});
