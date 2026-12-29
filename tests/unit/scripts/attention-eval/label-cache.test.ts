// @vitest-environment node
import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { MAX_EXCERPT_CHARS } from "../../../../scripts/attention-eval/lib/blind";
import {
	historyLabel,
	historyScore,
	readHistory,
} from "../../../../scripts/attention-eval/lib/history";
import {
	cacheKey,
	readCache,
	readFailures,
	writeFailures,
	writeLabel,
} from "../../../../scripts/attention-eval/lib/label-cache";
import { shuffled } from "../../../../scripts/attention-eval/lib/split";
import {
	assistant,
	fakeClaude,
	init,
	result,
	type Script,
	TURN_TOKENS,
	turn,
} from "./fake-claude";
import { claude, codex, makeHome, type Turn, uuid } from "./make-home";

const DONE = "All tests passed. The fix is done.";
const ASKS = "Which database should the migration target?";

describe("cacheKey", () => {
	it("cache key changes with sample, rubric and labeller version", () => {
		const base = { excerpt: "a", rubricVersion: 1, labellerVersion: "v" };
		const keys = [
			base,
			{ ...base, excerpt: "b" },
			{ ...base, rubricVersion: 2 },
			{ ...base, labellerVersion: "w" },
		].map(cacheKey);

		expect(new Set(keys).size).toBe(4);
		expect(cacheKey({ ...base })).toBe(keys[0]);
	});

	it("keeps the key's parts and no excerpt, one file per key", () => {
		const cache = makeHome();
		const excerpt = "an invented zebra";
		const label = {
			label: "ready",
			tokens: 7,
			labellerVersion: "claude 9.9.9 m",
			caseId: "claude-000000000000-t1",
		} as const;

		writeLabel(cache, excerpt, label);

		const key = cacheKey({ excerpt, rubricVersion: 1, ...label });
		expect(readdirSync(cache)).toEqual([`${key}.json`]);
		const text = readFileSync(join(cache, `${key}.json`), "utf8");
		expect(text).not.toContain("zebra");
		expect(JSON.parse(text)).toEqual({
			...label,
			rubricVersion: 1,
			excerptHash: expect.stringMatching(/^[0-9a-f]{64}$/),
		});
		expect(readCache(cache).find(excerpt)?.label).toBe("ready");
		expect(readCache(cache).find("another")).toBeUndefined();
	});

	it("writes through no file or link that lies in the folder", () => {
		const cache = makeHome();
		const outside = join(makeHome(), "notes.txt");
		writeFileSync(outside, "the user's own");
		const link = `.failures.json.${process.pid}`;
		symlinkSync(outside, join(cache, link));

		writeFailures(cache, { a: { reason: "limit", tokens: 1 } });

		expect(readFileSync(outside, "utf8")).toBe("the user's own");
		expect(readFailures(cache).failures).toEqual({
			a: { reason: "limit", tokens: 1 },
		});
		expect(readdirSync(cache).sort()).toEqual([link, "failures.json"]);
	});

	it("writes nothing that would lie in a Git worktree", () => {
		const repo = makeHome();
		mkdirSync(join(repo, ".git"));
		writeFileSync(join(repo, "tracked"), "tracked");
		const cache = makeHome();
		symlinkSync(join(repo, "tracked"), join(cache, "failures.json"));
		const linked = join(makeHome(), "cache");
		symlinkSync(join(repo, "new"), linked);

		for (const dir of [cache, linked, join(repo, "deep/new")]) {
			expect(() => writeFailures(dir, {}), dir).toThrow(
				/inside a Git worktree/,
			);
		}

		expect(readFileSync(join(repo, "tracked"), "utf8")).toBe("tracked");
		expect(readdirSync(repo).sort()).toEqual([".git", "tracked"]);
	});

	it("reads past a damaged or foreign file", () => {
		const cache = makeHome();
		writeFileSync(join(cache, "a.json"), "{");
		writeFileSync(join(cache, "b.json"), '{"label": "ready"}');

		expect(readCache(cache).find("a")).toBeUndefined();
	});

	it("skips and counts a file with missing fields or damaged text", () => {
		const cache = makeHome();
		writeLabel(cache, "good", {
			label: "ready",
			tokens: 7,
			labellerVersion: "v",
			caseId: "c",
		});
		const whole = JSON.parse(
			readFileSync(join(cache, readdirSync(cache)[0]), "utf8"),
		);
		for (const [n, field] of ["labellerVersion", "tokens"].entries()) {
			writeFileSync(
				join(cache, `${String(n).repeat(64)}.json`),
				JSON.stringify({ ...whole, [field]: undefined }),
			);
		}
		writeFileSync(join(cache, `${"a".repeat(64)}.json`), "{");

		const read = readCache(cache);

		expect(read.damaged).toBe(3);
		expect(read.tokens).toBe(7);
		expect(read.find("good")?.label).toBe("ready");
		writeFileSync(join(cache, "failures.json"), "{");
		expect(readFailures(cache)).toEqual({ failures: {}, damaged: 1 });
		writeFileSync(
			join(cache, "failures.json"),
			'{"a": {"reason": "error", "tokens": 3}, "b": {"reason": "error"}}',
		);
		expect(readFailures(cache)).toEqual({
			failures: { a: { reason: "error", tokens: 3 } },
			damaged: 1,
		});
	});
});

/** One Claude conversation of its own for each turn, all on the evaluation side. */
function labelHome(turns: readonly Turn[], codexTurns: readonly Turn[] = []) {
	const home = makeHome();
	turns.forEach((one, i) => {
		claude(home, uuid(i + 1), [one]);
	});
	codexTurns.forEach((one, i) => {
		codex(home, uuid(100 + i), [one]);
	});
	const file = join(home, "split.json");
	writeFileSync(
		file,
		JSON.stringify({
			seed: 5,
			createdAt: new Date().toISOString(),
			tuning: [],
			evaluation: [
				...turns.map((_, i) => `claude:${uuid(i + 1)}`),
				...codexTurns.map((_, i) => `codex:${uuid(100 + i)}`),
			],
		}),
	);
	const cache = join(home, "cache");
	const run = (
		script: Parameters<typeof fakeClaude>[0],
		max = 40,
		side: "tuning" | "evaluation" = "evaluation",
	) => {
		const fake = fakeClaude(script);
		return historyLabel({
			home,
			file,
			cache,
			max,
			side,
			spawn: fake.spawn,
			model: "opus",
			managedSettings: [],
		}).then((lines) => ({ lines, ...fake }));
	};
	const score = async (withCache = true) => {
		const out = join(home, "out");
		return historyScore({
			home,
			file,
			out,
			cache: withCache ? cache : undefined,
		});
	};
	return { home, file, cache, run, score };
}

/** Says `waiting` of a reply that asks, `ready` of the rest. */
const judge = (excerpt: string) =>
	excerpt.includes("?") ? "waiting" : "ready";

describe("history label", () => {
	const turns: Turn[] = Array.from({ length: 5 }, (_, i) => ({
		reply: `Zebra ${i} is done.`,
		report: i === 0 ? "ready" : undefined,
	}));

	it("draws at random by the seed and goes on where the cache leaves off", async () => {
		const { home, run } = labelHome(turns);
		const ids = turns.map((_, i) => uuid(i + 1));
		const { examples } = await readHistory(home, "claude", ids);
		const drawn = shuffled(examples.map((e) => e.caseId).sort(), 5);
		const labelled = (lines: string[]) =>
			lines.filter((l) => l.startsWith("claude-")).sort();
		const expected = (ids: string[]) => ids.map((id) => `${id} ready`).sort();

		const first = await run(judge, 2);
		const second = await run(judge, 2);
		const third = await run(judge, 2);
		const fourth = await run(judge, 2);

		expect(labelled(first.lines)).toEqual(expected(drawn.slice(0, 2)));
		expect(labelled(second.lines)).toEqual(expected(drawn.slice(2, 4)));
		expect(labelled(third.lines)).toEqual(expected(drawn.slice(4)));
		expect(fourth.calls).toEqual([]);
		expect(first.lines).toContain(`labelling tokens: ${4 * TURN_TOKENS}`);
		expect(first.lines.join("\n")).not.toContain("Zebra");
		expect(first.lines.join("\n")).not.toContain("request 0");
	});

	it("runs at most two processes at a time", async () => {
		const { run } = labelHome(turns);

		const { calls, running } = await run(judge);

		expect(calls).toHaveLength(5);
		expect(running).toEqual({ now: 0, most: 2 });
	});

	it("skips unblindable replies without using up the draw", async () => {
		const { run } = labelHome([
			{ reply: "report_session_status" },
			{ reply: DONE },
		]);

		const { calls, lines } = await run(judge, 1);

		expect(calls).toHaveLength(1);
		expect(lines).toContain("not labelled, blinding: 1");
	});

	it.each([
		["the CLI is missing", { missing: true }, "cli-missing", 2],
		["isolation fails", { exitEarly: true }, "isolation", 4],
	] satisfies [string, Script, string, number][])(
		"stops early when %s",
		async (_what, script, reason, most) => {
			const { run } = labelHome([...turns, ...turns]);

			const { calls, lines } = await run(script);

			expect(calls.length).toBeLessThanOrEqual(most);
			expect(lines).toContain(`not labelled, ${reason}: ${calls.length}`);
		},
	);

	it("draws the replies that failed before last", async () => {
		const { run } = labelHome(turns);
		const error = [init(), result("", { is_error: true })];

		const failed = await run({ answer: () => error }, 2);
		const next = await run(judge, 3);
		const last = await run(judge, 3);

		expect(failed.calls).toHaveLength(2);
		const labelled = (lines: string[]) =>
			lines.filter((l) => l.startsWith("claude-"));
		const sent = (calls: typeof next.calls) =>
			calls.map((c) => c.messages[1]).sort();
		expect(labelled(next.lines)).toHaveLength(3);
		expect(sent(last.calls)).toEqual(sent(failed.calls));
	});

	it("starts no session once the account limit is reached", async () => {
		const { run } = labelHome(turns);

		const { calls, lines } = await run({
			probe: [init(), result("", { is_error: true, api_error_status: 429 })],
		});

		// One for each of the two that run at once.
		expect(calls).toHaveLength(2);
		expect(lines).toContain("not labelled, account limit: 2");
		expect(lines).toContain("stopped: the account has reached its limit");
	});

	/** An excerpt turn that read far more than the excerpt. */
	const tooMuch = [
		init(),
		result("ready", { usage: { ...result("").usage, input_tokens: 9_000 } }),
	];
	const gate = () => {
		let open = () => {};
		const opened = new Promise<void>((resolve) => {
			open = resolve;
		});
		return { open, opened };
	};

	// The second session does something only once the first has raised the alarm,
	// and the first is not gone before the second is.
	it.each<[string, number, () => Script[]]>([
		[
			"has not sent its excerpt yet",
			1,
			() => {
				const [alarm, over] = [gate(), gate()];
				return [
					{
						answer: () => tooMuch,
						onKill: alarm.open,
						hold: { close: over.opened },
					},
					{ hold: { probe: alarm.opened }, onKill: over.open },
				];
			},
		],
		[
			"waits for its answer",
			2,
			() => {
				const [sent, alarm, over] = [gate(), gate(), gate()];
				return [
					{
						answer: () => tooMuch,
						onKill: alarm.open,
						hold: { answer: sent.opened, close: over.opened },
					},
					{
						answer: () => {
							sent.open();
							return turn("ready");
						},
						hold: { answer: alarm.opened },
						onKill: over.open,
					},
				];
			},
		],
		[
			"has its answer and is closing",
			2,
			() => {
				const [answered, alarm] = [gate(), gate()];
				return [
					{
						answer: () => tooMuch,
						onKill: alarm.open,
						hold: { answer: answered.opened },
					},
					{ onKill: answered.open, hold: { close: alarm.opened } },
				];
			},
		],
	])(
		"a broken isolation stops a session that %s",
		async (_what, messages, scripts) => {
			const { cache, run } = labelHome(turns);

			const { calls, lines } = await run(scripts());

			expect(calls.map((c) => c.messages.length)).toEqual([2, messages]);
			expect(calls[1].signals).not.toEqual([]);
			expect(readdirSync(cache)).toEqual(["failures.json"]);
			expect(lines.filter((l) => l.startsWith("stopped:"))).toEqual([
				"stopped: an excerpt turn read more input tokens than its excerpt explains",
			]);
			expect(lines).toContain("labelled now: 0");
			const { failures } = readFailures(cache);
			expect(
				Object.values(failures)
					.map((f) => f.reason)
					.sort(),
			).toEqual(["isolation (token check)", "stopped"]);
			const spent = Object.values(failures).reduce((n, f) => n + f.tokens, 0);
			expect(lines).toContain(`labelling tokens: ${spent}`);
		},
	);

	const hook = { type: "system", subtype: "hook_started", hook_name: "x" };

	it.each<[string, object[]]>([
		["an unclean init", turn("ready", { tools: ["Read"] })],
		["a hook event", [hook, ...turn("ready")]],
		["a tool call", [init(), assistant("m", { type: "tool_use" })]],
		["an unknown event", [init(), { type: "surprise" }]],
	])("one excerpt turn with %s ends the run", async (_what, events) => {
		const { cache, run } = labelHome([...turns, ...turns, ...turns]);
		// Every second one is clean.
		const scripts = Array.from({ length: 15 }, (_, i) =>
			i % 2 === 0 ? { answer: () => events } : {},
		);

		const { calls, lines } = await run(scripts);

		expect(calls).toHaveLength(2);
		expect(lines).toContain("not labelled, isolation (after the excerpt): 1");
		expect(lines.filter((l) => l.startsWith("stopped:"))).toEqual([
			"stopped: isolation did not hold after an excerpt was sent",
		]);
		expect(readdirSync(cache)).toEqual(["failures.json"]);
	});

	it("goes on after an error, or isolation that failed in time", async () => {
		const { cache, run } = labelHome(turns);

		const { calls, lines } = await run([
			{ answer: () => [init(), result("", { is_error: true })] },
			{ exitEarly: true },
		]);

		expect(calls).toHaveLength(5);
		expect(lines).toContain("labelled now: 3");
		expect(
			Object.values(readFailures(cache).failures)
				.map((f) => f.reason)
				.sort(),
		).toEqual(["error", "isolation"]);
	});

	it("refuses a cache folder inside a Git worktree", async () => {
		const { home, file } = labelHome([{ reply: DONE }]);
		const repo = join(home, "repo");
		mkdirSync(join(repo, ".git"), { recursive: true });
		const cache = join(repo, "cache");
		const fake = fakeClaude();

		await expect(
			historyLabel({
				home,
				file,
				cache,
				max: 1,
				side: "evaluation",
				spawn: fake.spawn,
				model: "opus",
			}),
		).rejects.toThrow(/Git worktree/);
		await expect(
			historyScore({ home, file, out: join(home, "out"), cache }),
		).rejects.toThrow(/Git worktree/);
		expect(fake.calls).toEqual([]);
		expect(existsSync(cache)).toBe(false);
	});
});

describe("history score with labels", () => {
	const turns: Turn[] = [
		{ reply: DONE, report: "ready" },
		{ reply: ASKS, report: "ready" },
		{ reply: "Which database should the rollback use?", report: "waiting" },
		{ reply: "The zebra is here." },
	];
	const answers = (excerpt: string) =>
		excerpt.includes("zebra") ? "no idea" : judge(excerpt);
	const rowOf = (
		scores: Awaited<ReturnType<typeof historyScore>>["scores"],
		labelSource: string,
		capability: string,
	) =>
		scores.find(
			(r) =>
				r.provider === "claude" &&
				r.labelSource === labelSource &&
				r.capability === capability,
		)?.score;

	it("adds model rows beside the self-report rows", async () => {
		const { run, score } = labelHome(turns, [{ reply: DONE }]);
		const before = await score(false);
		await run(answers);

		const { scores, input, markdown } = await score();

		for (const capability of ["ready", "conversational-waiting"]) {
			expect(rowOf(scores, "self-report", capability)).toEqual(
				rowOf(before.scores, "self-report", capability),
			);
		}
		expect(rowOf(scores, "model", "conversational-waiting")).toMatchObject({
			labelled: 2,
			predicted: 2,
			truePositives: 2,
			uncertain: 1,
			unlabelled: 0,
		});
		expect(rowOf(scores, "model", "ready")).toMatchObject({
			labelled: 1,
			predicted: 1,
			truePositives: 1,
			uncertain: 1,
		});
		expect(new Set(scores.map((r) => r.outcome))).toEqual(
			new Set(["insufficient evidence"]),
		);
		expect(input.labellingTokens).toBe(8 * TURN_TOKENS);
		expect(markdown).toContain(`- Labelling: ${8 * TURN_TOKENS}`);
		expect(markdown).toContain("| claude | ready | waiting | 1 |");
		expect(markdown).toContain(
			"- claude self-report and model label agree: 2 of 3",
		);
		expect(markdown).toContain(
			"| codex | isolation: Codex cannot be run with its tools removed | 1 |",
		);
		expect(markdown).not.toContain(DONE);
		expect(markdown).not.toContain(ASKS);
		expect(before.markdown).not.toContain("Label source: model");
	});

	it("shows which replies were refused beside those labelled", async () => {
		const { run, score } = labelHome(
			[
				{ reply: DONE, report: "ready" },
				{ reply: ASKS, report: "waiting" },
				{ reply: `${DONE} It calls useState("ready").`, report: "ready" },
				{ reply: "The session status page is fixed.", report: "ready" },
				{ reply: "z".repeat(MAX_EXCERPT_CHARS), report: "waiting" },
				{ reply: `[request]\n\n${ASKS}` },
				{ reply: `${DONE} It wrote {"cursorRow":3}.`, report: "ready" },
			],
			[{ reply: "The session status page is fixed.", report: "ready" }],
		);
		const tableOf = (input: Awaited<ReturnType<typeof score>>["input"]) =>
			input.tables?.find((t) => t.title === "Refused and labelled replies");
		await run(judge, 1);
		const early = await score();
		await run(judge);

		const { input, markdown } = await score();

		// Refusals are counted beyond the draw too.
		expect(tableOf(early.input)?.rows[0]).toEqual([
			...["claude", "all", "all", 7, 1, 5, 1, 1, 1, 1, 1],
		]);
		const table = tableOf(input);
		expect(table?.columns).toEqual([
			...["CLI", "Split by", "Value", "Replies", "Labelled", "Refused"],
			...["Length", "Recording", "Status mention", "State word", "Other"],
		]);
		expect(table?.rows).toEqual([
			["claude", "all", "all", 7, 2, 5, 1, 1, 1, 1, 1],
			["claude", "self-report", "waiting", 2, 1, 1, 1, 0, 0, 0, 0],
			["claude", "self-report", "ready", 4, 1, 3, 0, 1, 1, 1, 0],
			["claude", "self-report", "no report", 1, 0, 1, 0, 0, 0, 0, 1],
			["claude", "verdict", "waiting", 2, 1, 1, 0, 0, 0, 0, 1],
			["claude", "verdict", "ready", 4, 1, 3, 0, 1, 1, 1, 0],
			["claude", "verdict", "unknown", 1, 0, 1, 1, 0, 0, 0, 0],
		]);
		expect(input.limitations.join("\n")).toMatch(
			/refused .*never sent, so the model rows leave them out/,
		);
		expect(markdown).toContain("| claude | blinding | 5 |");
		expect((await score(false)).markdown).not.toMatch(/refused/i);
	});

	it("never uses the cached label of a reply that is now refused", async () => {
		const reply = `${DONE} Status: ready`;
		const { cache, run, score } = labelHome([{ reply, report: "ready" }]);
		writeLabel(
			cache,
			`<<<EXCERPT-DATA\n[request]\nrequest 0\n[final reply]\n${reply}\nEXCERPT-DATA>>>`,
			{ label: "ready", tokens: 3, labellerVersion: "claude 1 m", caseId: "c" },
		);

		const { calls } = await run(judge);
		const { scores, markdown } = await score();

		expect(calls).toEqual([]);
		expect(rowOf(scores, "model", "ready")).toMatchObject({ labelled: 0 });
		expect(markdown).toContain("| claude | blinding | 1 |");
	});

	it("totals the tokens of both sides", async () => {
		const { home, file, run, score } = labelHome(turns);
		await run(answers);
		const split = JSON.parse(readFileSync(file, "utf8"));
		claude(home, uuid(50), [{ reply: "A tuning zebra is done." }]);
		writeFileSync(
			file,
			JSON.stringify({
				...split,
				createdAt: new Date().toISOString(),
				tuning: [`claude:${uuid(50)}`],
			}),
		);
		await run(answers, 40, "tuning");

		const { input } = await score();

		expect(input.labellingTokens).toBe(10 * TURN_TOKENS);
	});

	it("counts damaged cache files and still scores", async () => {
		const { cache, run, score } = labelHome(turns);
		await run(answers);
		writeFileSync(join(cache, `${"a".repeat(64)}.json`), "{");
		writeFileSync(join(cache, "failures.json"), "{");

		const { markdown, input } = await score();

		expect(input.meta.counts["damaged cache files"]).toBe(2);
		expect(markdown).not.toContain("NaN");
	});

	it("falls back to self-reports when the CLI is missing", async () => {
		const { run, score } = labelHome(turns);
		await run({ missing: true });

		const { scores, markdown } = await score();

		expect(rowOf(scores, "self-report", "ready")).toMatchObject({
			labelled: 2,
		});
		expect(rowOf(scores, "model", "ready")).toMatchObject({ labelled: 0 });
		expect(markdown).toContain("| claude | cli-missing | 2 |");
		expect(markdown).toContain("| claude | not drawn | 2 |");
	});

	it("scores from the cache with no CLI installed", async () => {
		const { run, score, file, cache, home } = labelHome(turns);
		await run(answers);
		const first = await score();

		const out = join(home, "again");
		// Run by path, so that no folder with a `claude` in it is searched.
		execFileSync(
			process.execPath,
			[
				"node_modules/tsx/dist/cli.mjs",
				"--tsconfig",
				"scripts/tsconfig.tsx.json",
				"scripts/attention-eval/cli.ts",
				...["history", "score", "--home", home, "--file", file],
				...["--out", out, "--cache", cache],
			],
			{ stdio: "pipe", env: { ...process.env, PATH: "/usr/bin:/bin" } },
		);

		const again = JSON.parse(readFileSync(join(out, "report.json"), "utf8"));
		expect(again.scores).toEqual(JSON.parse(JSON.stringify(first.scores)));
		expect((await score()).scores).toEqual(first.scores);
	}, 60_000);

	it("refuses a cache folder that is not there", async () => {
		const { score } = labelHome(turns);

		await expect(score()).rejects.toThrow(/no label cache/);
	});

	it("says from the command line that Codex labelling is skipped", () => {
		const output = execFileSync(
			"node_modules/.bin/tsx",
			[
				"--tsconfig",
				"scripts/tsconfig.tsx.json",
				"scripts/attention-eval/cli.ts",
				...["history", "label", "--cli", "codex"],
			],
			{ encoding: "utf8", stdio: "pipe" },
		);

		expect(output).toContain(
			"codex labelling skipped: Codex cannot be run with its tools removed",
		);
	}, 60_000);
});
