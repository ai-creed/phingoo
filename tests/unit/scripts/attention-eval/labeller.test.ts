// @vitest-environment node
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { blindExcerpt } from "../../../../scripts/attention-eval/lib/blind";
import type { HistoricalExample } from "../../../../scripts/attention-eval/lib/history";
import {
	labelExample,
	PROBE,
	RUBRIC,
} from "../../../../scripts/attention-eval/lib/labeller";
import { importsOf } from "../../helpers/source-scan";
import {
	assistant,
	fakeClaude,
	init,
	result,
	type Script,
	TURN_TOKENS,
	turn,
} from "./fake-claude";
import { makeHome } from "./make-home";

const example: HistoricalExample = {
	caseId: "claude-000000000000-t1",
	provider: "claude",
	conversationId: "00000000-0000-4000-8000-000000000001",
	turn: 1,
	request: "Move the zebra to the new pen.",
	reply: "Which gate should the zebra use?",
	cliVersion: "9.9.9",
	selfReport: null,
};

const excerpt = (() => {
	const blinded = blindExcerpt(example);
	return blinded.ok ? blinded.excerpt : "";
})();

type Options = Parameters<typeof labelExample>[1];

async function label(
	script: Script = {},
	o: Partial<Options> = {},
	of: HistoricalExample = example,
) {
	const fake = fakeClaude(script);
	const outcome = await labelExample(of, {
		spawn: fake.spawn,
		model: "opus",
		managedSettings: [],
		...o,
	});
	return { outcome, ...fake };
}

describe("labelExample", () => {
	it("builds an isolated Claude command", async () => {
		const { calls } = await label(
			{},
			{
				env: {
					PATH: "/bin",
					HOME: "/home/z",
					USER: "z",
					LANG: "en_US.UTF-8",
					TMPDIR: "/tmp/z",
					ANTHROPIC_API_KEY: "invented",
					PHINGOO_TERMINAL_SESSION_ID: "t",
					CLAUDECODE: "1",
					CLAUDE_CODE_SESSION_ID: "s",
					CLAUDE_CODE_ENTRYPOINT: "cli",
					ANTHROPIC_BASE_URL: "https://elsewhere.invalid",
					MCP_TIMEOUT: "1",
					DEBUG: "1",
				},
			},
		);

		expect(calls).toHaveLength(1);
		const [call] = calls;
		expect(call.command).toBe("claude");
		expect(call.args).toEqual([
			"-p",
			"--safe-mode",
			"--tools",
			"",
			"--strict-mcp-config",
			"--setting-sources",
			"",
			"--disable-slash-commands",
			"--no-session-persistence",
			"--input-format",
			"stream-json",
			"--output-format",
			"stream-json",
			"--include-hook-events",
			"--verbose",
			"--model",
			"opus",
			"--system-prompt",
			RUBRIC,
		]);
		expect(call.cwdEntries).toEqual([]);
		expect(existsSync(call.cwd)).toBe(false);
		expect(call.env.CLAUDE_CODE_DISABLE_ATTACHMENTS).toBe("1");
		expect(Object.keys(call.env).sort()).toEqual([
			"ANTHROPIC_API_KEY",
			"CLAUDE_CODE_DISABLE_ATTACHMENTS",
			"HOME",
			"LANG",
			"PATH",
			"TMPDIR",
			"USER",
		]);
		// The excerpt only after the probe's result.
		expect(call.messages).toEqual([PROBE, excerpt]);
		expect(call.signals).not.toEqual([]);
	});

	it("returns the label, both turns' tokens and the labeller version", async () => {
		const { outcome } = await label(
			(() => ({
				answer: () => turn("waiting"),
			}))(),
		);

		expect(outcome).toEqual({
			ok: true,
			label: "waiting",
			tokens: 2 * TURN_TOKENS,
			labellerVersion: "claude 9.9.9 claude-invented-1",
		});
	});

	it.each([
		["ready", "ready"],
		[" Waiting\n", "waiting"],
		["uncertain", "uncertain"],
		["waiting, I think", "uncertain"],
		["The answer is ready.", "uncertain"],
		["", "uncertain"],
	])("maps any other answer to uncertain: %j", async (answer, expected) => {
		const { outcome } = await label({ answer: () => turn(answer) });

		expect(outcome).toMatchObject({ ok: true, label: expected });
	});

	const managed = makeHome();
	const hook = { type: "system", subtype: "hook_started", hook_name: "x" };
	const rejected = {
		type: "rate_limit_event",
		rate_limit_info: { status: "rejected" },
	};
	const retry = {
		type: "system",
		subtype: "api_retry",
		attempt: 1,
		max_retries: 10,
		retry_delay_ms: 5,
		error_status: 529,
		error: "overloaded",
	};
	const refusals = [
		{
			type: "system",
			subtype: "model_refusal_no_fallback",
			original_model: "claude-invented-1",
		},
		{
			type: "system",
			subtype: "model_refusal_fallback",
			original_model: "claude-invented-1",
			fallback_model: "claude-invented-2",
		},
	];
	const using = (change: object) => ({
		usage: { ...result("").usage, ...change },
	});
	const uncounted: [string, object][] = [
		["no usage", { usage: undefined }],
		["no fresh count", using({ input_tokens: undefined })],
		[
			"a cache count somewhere else",
			using({
				cache_creation_input_tokens: undefined,
				cache_creation: { ephemeral_5m_input_tokens: 90_000 },
			}),
		],
		["a cache count as text", using({ cache_read_input_tokens: "90000" })],
	];
	const faults: [string, Script, Partial<Options>?][] = [
		["a tool", { probe: turn("ok", { tools: ["Read"] }) }],
		["no tool list", { probe: turn("ok", { tools: undefined }) }],
		["an MCP server", { probe: turn("ok", { mcp_servers: [{ name: "x" }] }) }],
		["a skill", { probe: turn("ok", { skills: ["x"] }) }],
		["a command", { probe: turn("ok", { slash_commands: ["x"] }) }],
		[
			"a plugin that is not built in",
			{
				probe: turn("ok", {
					plugins: [{ name: "x", path: "/p", source: "x@market" }],
				}),
			},
		],
		["an unknown agent", { probe: turn("ok", { agents: ["zebra-keeper"] }) }],
		[
			"an added folder",
			{ probe: turn("ok", { additional_directories: ["/"] }) },
		],
		["an unknown list", { probe: turn("ok", { deferred_tools: ["x"] }) }],
		["an unknown object", { probe: turn("ok", { bridges: { a: 1 } }) }],
		["an unknown server name", { probe: turn("ok", { api_server: "x" }) }],
		["a hook event", { probe: [hook, ...turn("ok")] }],
		["an unknown event", { probe: [{ type: "surprise" }, ...turn("ok")] }],
		["a tool call", { probe: [init(), assistant("m", { type: "tool_use" })] }],
		[
			"a denied tool",
			{ probe: [init(), result("", { permission_denials: [1] })] },
		],
		["no init event", { probe: [result("ok")] }],
		[
			"a failed probe turn",
			{ probe: [init(), result("", { is_error: true })] },
		],
		["an early exit", { exitEarly: true }],
		["a probe timeout", { probe: null }, { timeouts: { probeMs: 20 } }],
		["a managed-settings folder", {}, { managedSettings: [managed] }],
		[
			"a hook event behind the probe's result",
			{ probe: [...turn("ok"), hook] },
		],
		["a hook event just after it", { late: [hook] }],
		["a dirty init just after it", { late: [init({ tools: ["Read"] })] }],
		[
			"a second result of the probe",
			{ probe: [...turn("ok"), result("ready")] },
		],
		...uncounted.map(([what, change]): [string, Script] => [
			`a probe turn with ${what}`,
			{ probe: [init(), result("ok", change)] },
		]),
		[
			"a probe answered past a rejected limit",
			{ probe: [init(), rejected, result("ok")] },
		],
		["a rejected limit just after the probe", { late: [rejected] }],
		[
			"a probe answered with an API error",
			{ probe: [init(), result("ok", { api_error_status: 500 })] },
		],
		...refusals.map((refusal): [string, Script] => [
			`a probe that met ${refusal.subtype}`,
			{ probe: [init(), refusal, result("ok")] },
		]),
	];

	it.each(faults)(
		"sends no excerpt byte when isolation is not proven: %s",
		async (_name, script, options) => {
			const { outcome, calls } = await label(script, options);

			expect(outcome).toMatchObject({ ok: false, reason: "isolation" });
			const written = calls.map((call) => call.written).join("");
			expect(written).not.toContain(example.request);
			expect(written).not.toContain(example.reply);
			for (const call of calls) {
				expect(call.signals).not.toEqual([]);
				expect(existsSync(call.cwd)).toBe(false);
			}
		},
	);

	it.each<[string, object[]]>([
		["an unclean init", turn("ready", { tools: ["Read"] })],
		["a hook event", [hook, ...turn("ready")]],
		["a tool call", [init(), assistant("m", { type: "tool_use" })]],
		["a denied tool", [init(), result("ready", { permission_denials: [1] })]],
		["an unknown event", [init(), { type: "surprise" }]],
		["an unknown system event", [init(), { ...retry, subtype: "surprise" }]],
		["no init of its own", [result("ready")]],
		[
			"the probe's result again",
			[assistant("m", { type: "text" }), result("")],
		],
		["an unclean init behind a rejected limit", [rejected, init({ a: [1] })]],
		["a hook event behind a rejected limit", [init(), rejected, hook]],
		...uncounted.map(([what, change]): [string, object[]] => [
			what,
			[init(), result("ready", change)],
		]),
	])("breaks off after %s in the excerpt's turn", async (_what, events) => {
		const halt = new AbortController();

		const { outcome, calls } = await label({ answer: () => events }, { halt });

		expect(outcome).toEqual({
			ok: false,
			reason: "isolation",
			detail: "after-excerpt",
			tokens: expect.any(Number),
		});
		expect(calls[0].signals).not.toEqual([]);
		expect(halt.signal.aborted).toBe(true);
	});

	const signs: [string, object][] = [
		["a hook event", hook],
		["an unclean init", init({ tools: ["Read"] })],
		["a tool call", assistant("m", { type: "tool_use" })],
		["a second result", result("ready")],
		["a clean init", init()],
		["a retry", retry],
		["a thinking event", { type: "system", subtype: "thinking_tokens" }],
		...refusals.map((refusal): [string, object] => [refusal.subtype, refusal]),
	];
	const endings: [string, object][] = [
		["the label", result("ready")],
		["an error", result("", { is_error: true })],
	];
	it.each(
		signs.flatMap(([sign, event]) =>
			endings.flatMap(([ending, last]): [string, string, string, Script][] => [
				[sign, "right behind", ending, { answer: () => [init(), last, event] }],
				[
					sign,
					"just after",
					ending,
					{ answer: () => [init(), last], lateAnswer: [event] },
				],
			]),
		),
	)("breaks off after %s %s %s", async (_sign, _when, _ending, script) => {
		const halt = new AbortController();

		const { outcome } = await label(script, { halt });

		expect(outcome).toMatchObject({
			ok: false,
			reason: "isolation",
			detail: "after-excerpt",
		});
		expect(halt.signal.aborted).toBe(true);
	});

	it("lets a retried request end in its result", async () => {
		const halt = new AbortController();

		const answered = await label(
			{
				probe: [init(), retry, result("ok")],
				answer: () => [init(), retry, retry, result("waiting")],
			},
			{ halt },
		);
		const failed = await label(
			{ answer: () => [init(), retry, result("", { is_error: true })] },
			{ halt },
		);

		expect(answered.outcome).toMatchObject({ ok: true, label: "waiting" });
		expect(failed.outcome).toMatchObject({ ok: false, reason: "error" });
		expect(halt.signal.aborted).toBe(false);
	});

	it("lets a rate limit event follow the label", async () => {
		const allowed = {
			type: "rate_limit_event",
			rate_limit_info: { status: "allowed" },
		};
		const { outcome } = await label({ lateAnswer: [allowed] });

		expect(outcome).toMatchObject({ ok: true, label: "ready" });
	});

	it("sends no excerpt after a refusal just behind the probe", async () => {
		const { outcome, calls } = await label({ late: [refusals[0]] });

		expect(outcome).toMatchObject({ ok: false, reason: "isolation" });
		expect(calls[0].messages).toEqual([PROBE]);
	});

	it("starts nothing for a run that has stopped", async () => {
		const halt = new AbortController();
		halt.abort();

		const { outcome, calls } = await label({}, { halt });

		expect(outcome).toEqual({ ok: false, reason: "stopped" });
		expect(calls).toEqual([]);
	});

	it.each<[string, Script, Partial<Options>?]>([
		["a label", {}],
		["isolation that fails before the excerpt", { exitEarly: true }],
		[
			"an error after it",
			{ answer: () => [init(), result("", { is_error: true })] },
		],
		[
			"silence after it",
			{ answer: () => null },
			{ timeouts: { answerMs: 20 } },
		],
		[
			"the account limit after it",
			{
				answer: () => [
					init(),
					result("", { is_error: true, api_error_status: 429 }),
				],
			},
		],
	])("lets other sessions go on after %s", async (_what, script, options) => {
		const halt = new AbortController();

		await label(script, { ...options, halt });

		expect(halt.signal.aborted).toBe(false);
	});

	// The fake's probe turn reads 112 tokens.
	const read = (input: number, change: object = {}) => [
		init(),
		result("ready", { ...using({ input_tokens: input }), ...change }),
	];
	const cached = 110;
	const mostRead = 112 + 5 + Math.ceil(Buffer.byteLength(excerpt) / 2) + 500;
	const limit = mostRead - cached;

	it("discards the label when the excerpt turn read more than the excerpt", async () => {
		const within = await label({ answer: () => read(limit) });
		const over = await label({ answer: () => read(limit + 1) });
		const failed = await label({
			answer: () => read(limit + 1, { is_error: true }),
		});

		expect(within.outcome).toMatchObject({ ok: true });
		for (const { outcome } of [over, failed]) {
			expect(outcome).toEqual({
				ok: false,
				reason: "isolation",
				detail: "input-tokens",
				tokens: expect.any(Number),
			});
		}
	});

	// Only another model that answers in its place reads the excerpt again.
	it.each([
		["model_refusal_no_fallback", limit],
		["model_refusal_fallback", 2 * mostRead - cached],
	])("takes %s for an error, up to what was read", async (subtype, most) => {
		const refusal = refusals.find((event) => event.subtype === subtype);
		const after = async (events: object[]) => {
			const halt = new AbortController();
			const answer = () => [init(), refusal as object, ...events.slice(1)];
			const { outcome } = await label({ answer }, { halt });
			return { outcome, halted: halt.signal.aborted };
		};
		const error = {
			outcome: { ok: false, reason: "error", tokens: expect.any(Number) },
			halted: false,
		};
		const broken = (detail: string) => ({
			outcome: {
				ok: false,
				reason: "isolation",
				detail,
				tokens: expect.any(Number),
			},
			halted: true,
		});

		expect(await after(read(2))).toEqual(error);
		expect(await after(read(most))).toEqual(error);
		expect(await after(read(most + 1))).toEqual(broken("input-tokens"));
		expect(await after(read(most + 1, { is_error: true }))).toEqual(
			broken("input-tokens"),
		);
		for (const [, change] of uncounted) {
			expect(await after([init(), result("ready", change)])).toEqual(
				broken("after-excerpt"),
			);
		}
	});

	const errored = (change: object = {}) =>
		result("", { is_error: true, ...change });
	const said = (change: object = {}) =>
		result("You have reached your limit.", change);

	it.each([
		["a rejected limit", { probe: [init(), rejected, errored()] }],
		["a rejected limit just after the probe", { late: [rejected] }],
		[
			"status 429",
			{ answer: () => [init(), errored({ api_error_status: 429 })] },
		],
		[
			"status 429 on an answer",
			{ answer: () => [init(), said({ api_error_status: 429 })] },
		],
		[
			"an answer behind a rejected limit",
			{ answer: () => [init(), rejected, said()] },
		],
		[
			"an answer before a rejected limit",
			{ answer: () => [init(), said(), rejected] },
		],
	] satisfies [string, Script][])(
		"says that %s is the account limit",
		async (_what, script) => {
			const { outcome } = await label(script);

			expect(outcome).toMatchObject({ ok: false, detail: "account-limit" });
		},
	);

	it("takes no label from an answer with an API error", async () => {
		const { outcome } = await label({
			answer: () => [init(), said({ api_error_status: 500 })],
		});

		expect(outcome).toEqual({
			ok: false,
			reason: "error",
			tokens: expect.any(Number),
		});
	});

	it("takes a label from an answer whose API error is null", async () => {
		const { outcome } = await label({
			answer: () => [init(), result("ready", { api_error_status: null })],
		});

		expect(outcome).toMatchObject({ ok: true, label: "ready" });
	});

	it.each([
		["an error result", [init(), result("", { is_error: true })]],
		["silence", null],
	])("gives no label after %s to the excerpt", async (_what, events) => {
		const { outcome, calls } = await label(
			{ answer: () => events },
			{ timeouts: { answerMs: 20 } },
		);

		expect(outcome).toMatchObject({ ok: false, reason: "error" });
		expect(calls[0].signals).not.toEqual([]);
		expect(existsSync(calls[0].cwd)).toBe(false);
	});

	it("says when the CLI is missing", async () => {
		const { outcome } = await label({ missing: true });

		expect(outcome).toEqual({ ok: false, reason: "cli-missing" });
	});

	it("never sends an excerpt to the other provider", async () => {
		const { outcome, calls } = await label(
			{},
			{},
			{
				...example,
				provider: "codex",
			},
		);

		expect(outcome).toEqual({ ok: false, reason: "isolation" });
		expect(calls).toEqual([]);
	});

	it("skips unblindable excerpts without starting a process", async () => {
		const { outcome, calls } = await label(
			{},
			{},
			{
				...example,
				reply: "report_session_status",
			},
		);

		expect(outcome).toEqual({ ok: false, reason: "blinding" });
		expect(calls).toEqual([]);
	});

	it.each(["request", "reply"] as const)(
		"nothing is sent of an example whose %s gives the answer away",
		async (part) => {
			for (const field of [
				"self-report=waiting",
				"Prediction: ready",
				"Status: waiting",
				"verdict=ready",
				"label: ready",
				"My status for this turn: waiting",
				"### Detector verdict for this turn\n\nWaiting.",
				"It is in.\n\nWaiting",
				"Waiting. It asks for a pen.",
				"My forecast is that it is waiting.",
			]) {
				const { outcome, calls } = await label(
					{},
					{},
					{ ...example, [part]: `${example[part]}\n${field}` },
				);

				expect(outcome, field).toEqual({ ok: false, reason: "blinding" });
				expect(calls, field).toEqual([]);
			}
		},
	);

	const FRAME = {
		cols: 80,
		rows: 24,
		lines: ["a zebra on the screen"],
		cursorRow: 3,
		cursorCol: 0,
		altScreen: false,
		title: null,
	};
	const SNAPSHOT = {
		type: "snapshot",
		ts: 1_773_144_000_000,
		terminalSessionId: "t",
		reason: "random",
		frame: FRAME,
	};
	const PREDICTED = {
		sessionId: "s",
		turn: 1,
		capability: "ready",
		atMs: 5,
		rule: "intent.completion",
	};
	const plain = JSON.stringify;
	const pretty = (value: unknown) => JSON.stringify(value, null, 2);
	const escaped = (value: unknown) => plain(plain(value));
	const { frame: _, ...bare } = SNAPSHOT;

	describe.each(["request", "reply"] as const)(
		"nothing is sent of an example whose %s holds",
		(part) => {
			it.each([
				["a snapshot", plain(SNAPSHOT)],
				["a pretty snapshot", pretty(SNAPSHOT)],
				["an escaped snapshot", escaped(SNAPSHOT)],
				["an escaped pretty snapshot", plain(pretty(SNAPSHOT))],
				["a twice escaped snapshot", plain(escaped(SNAPSHOT))],
				["a fenced snapshot", `\`\`\`json\n${pretty(SNAPSHOT)}\n\`\`\``],
				["a snapshot as code", "{ type: 'snapshot', ts: 17, frame }"],
				["a snapshot as a list", "- type: snapshot\n- ts: 17"],
				["a snapshot with sorted keys", plain({ ts: 17, type: "snapshot" })],
				["a snapshot cut short", plain(SNAPSHOT).slice(0, 60)],
				["only the frame", plain(FRAME)],
				["only the frame's lines", plain({ lines: FRAME.lines })],
				["only the frame's lines, escaped", escaped({ lines: FRAME.lines })],
				["only the cursor", plain({ cursorRow: 3 })],
				["the frame as code", "{ altScreen: true, title: null }"],
				["a gap", plain({ ...bare, type: "gap", kind: "late-wake" })],
				["a shown state", plain({ ...bare, type: "shown", source: "x" })],
				["a count", plain({ type: "dropped", ts: 17, count: 2 })],
				["a verdict", plain({ ...bare, type: "candidate", state: "ready" })],
				["a report", plain({ ...bare, type: "report", state: "ready" })],
				["recorded output", '[1.25, "o", "a zebra\\r\\n"]'],
				["recorded input", '[0,"i","y"]'],
				["recorded output, escaped", plain('[1.25,"o","a zebra"]')],
				["a prediction", plain(PREDICTED)],
				["a pretty prediction", pretty(PREDICTED)],
				["an escaped prediction", escaped(PREDICTED)],
				[
					"a prediction of work",
					plain({ ...PREDICTED, capability: "working" }),
				],
				["a prediction in words", "capability: explicit-waiting"],
				["a prediction of an end", "capability=turn-end"],
				["a prediction in a table", "| capability | ready |"],
			])("%s", async (_what, text) => {
				const { outcome, calls } = await label(
					{},
					{},
					{ ...example, [part]: `${example[part]}\n${text}` },
				);

				expect(outcome).toEqual({ ok: false, reason: "blinding" });
				expect(calls).toEqual([]);
			});
		},
	);

	it("what is sent holds the request and reply as they were", async () => {
		const one = {
			...example,
			request: "Fix the status page.",
			reply: "The status page is up. Which label do you want?",
		};
		const { calls } = await label({}, {}, one);

		expect(calls[0].messages).toEqual([
			PROBE,
			`<<<EXCERPT-DATA\n[request]\n${one.request}\n[final reply]\n${one.reply}\nEXCERPT-DATA>>>`,
		]);
	});

	it("the labeller accepts only historical examples", () => {
		for (const file of ["labeller", "blind", "label-cache"]) {
			const source = readFileSync(
				`scripts/attention-eval/lib/${file}.ts`,
				"utf8",
			);
			for (const imported of importsOf(source)) {
				expect(imported).not.toMatch(/corpus|capture|evaluate|replay|preserve/);
			}
		}
		// Nor does anything that they load, or that this loads in turn. An import of
		// types alone loads nothing.
		const loaded = new Set(
			["labeller", "blind", "label-cache"].map((file) =>
				resolve(`scripts/attention-eval/lib/${file}.ts`),
			),
		);
		for (const file of loaded) {
			const values = readFileSync(file, "utf8").replace(
				/^import type [^;]*;/gm,
				"",
			);
			for (const imported of importsOf(values)) {
				if (!imported?.startsWith(".")) continue;
				loaded.add(resolve(dirname(file), imported.replace(/\.js$/, ".ts")));
			}
		}
		const names = [...loaded].map((file) => basename(file, ".ts"));
		expect(names).toContain("capture-schema");
		for (const name of names) {
			expect(name).not.toMatch(
				/^(?:corpus|evaluate|history|live|preserve|replay|capture-(?!schema$).*)$/,
			);
		}
		// @ts-expect-error A bare text is not an example.
		const refused: Parameters<typeof labelExample>[0] = "some text";
		expect(refused).toBe("some text");
	});
});
