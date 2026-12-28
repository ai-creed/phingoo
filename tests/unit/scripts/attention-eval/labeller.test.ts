// @vitest-environment node
import { existsSync, readFileSync } from "node:fs";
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

	it.each([
		["init", turn("ready", { tools: ["Read"] })],
		["hook event", [hook, ...turn("ready")]],
		["tool call", [init(), assistant("m", { type: "tool_use" }), result("")]],
	])("discards the label if a later %s is not clean", async (_what, events) => {
		const { outcome, calls } = await label({ answer: () => events });

		expect(outcome).toEqual({
			ok: false,
			reason: "isolation",
			tokens: expect.any(Number),
		});
		expect(calls[0].signals).not.toEqual([]);
	});

	it.each([
		["no init of its own", [result("ready")]],
		[
			"the probe's result again",
			[assistant("m", { type: "text" }), result("")],
		],
	])("takes no label from a turn with %s", async (_what, events) => {
		const { outcome } = await label({ answer: () => events });

		expect(outcome).toMatchObject({ ok: false, reason: "isolation" });
	});

	// The fake's probe turn reads 112 tokens.
	const read = (input: number) => [
		init(),
		result("ready", {
			usage: { ...result("").usage, input_tokens: input },
		}),
	];
	const limit = 112 + 5 + Math.ceil(Buffer.byteLength(excerpt) / 2) + 500 - 110;

	it("discards the label when the excerpt turn read more than the excerpt", async () => {
		const within = await label({ answer: () => read(limit) });
		const over = await label({ answer: () => read(limit + 1) });

		expect(within.outcome).toMatchObject({ ok: true });
		expect(over.outcome).toEqual({
			ok: false,
			reason: "isolation",
			detail: "input-tokens",
			tokens: expect.any(Number),
		});
	});

	it("discards a label whose tokens cannot be checked", async () => {
		const { outcome } = await label({
			answer: () => [init(), result("ready", { usage: undefined })],
		});

		expect(outcome).toMatchObject({ ok: false, reason: "isolation" });
	});

	const rejected = {
		type: "rate_limit_event",
		rate_limit_info: { status: "rejected" },
	};
	const errored = (change: object = {}) =>
		result("", { is_error: true, ...change });

	it.each([
		["a rejected limit", { probe: [init(), rejected, errored()] }],
		[
			"status 429",
			{ answer: () => [init(), errored({ api_error_status: 429 })] },
		],
	] satisfies [string, Script][])(
		"says that %s is the account limit",
		async (_what, script) => {
			const { outcome } = await label(script);

			expect(outcome).toMatchObject({ ok: false, detail: "account-limit" });
		},
	);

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

	it("the labeller accepts only historical examples", () => {
		for (const file of ["labeller", "blind", "label-cache"]) {
			const source = readFileSync(
				`scripts/attention-eval/lib/${file}.ts`,
				"utf8",
			);
			for (const imported of importsOf(source)) {
				expect(imported).not.toMatch(/corpus|capture|evaluate|replay|preserve/);
			}
			// A value import from the reader would load the recordings' code too.
			expect(source).not.toMatch(/^import (?!type)[^;]*"\.\/history\.js"/m);
		}
		// @ts-expect-error A bare text is not an example.
		const refused: Parameters<typeof labelExample>[0] = "some text";
		expect(refused).toBe("some text");
	});
});
