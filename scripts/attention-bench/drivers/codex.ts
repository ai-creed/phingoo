// Records OpenAI Codex CLI sessions for the attention benchmark.
//
// This driver needs no Codex login (real-model sessions: codex-real.ts).
// Two tiers are recorded:
//   scripted-model  the real `codex` binary talking to the scripted Responses
//                   API in ../mock-llm/openai-responses.ts
//   no-login        the real binary with no provider: sign-in / config-error
//
//   npx tsx --tsconfig scripts/tsconfig.tsx.json \
//     scripts/attention-bench/drivers/codex.ts \
//     --versions 0.150.0,0.160.0 --count 40 --concurrency 4 --seed 1
//
// Flags: --scenarios a,b (default: weighted mix)  --dump (print screens)
//        --scratch <dir> (record into a scratch repo root, not the corpus)
// Codex installs: one npm prefix per version under PHINGOO_CODEX_INSTALLS
// (default ~/.cache/phingoo-attention/codex/<version>).
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fnv1a } from "../lib/split.js";
import type { MockItem, MockStep } from "../mock-llm/openai-responses.js";
import {
	loadHookTrust,
	runCodexPlan,
	type CodexPlan,
	type CodexSession,
} from "./codex-lib.js";
import {
	ANSWERS,
	COMMANDS,
	GATED_COMMANDS,
	PATCHES,
	PROMPTS,
	QUESTIONS,
	REASONING,
	REPOS,
	SLOW_COMMANDS,
} from "./codex-content.js";

type Rng = {
	next(): number;
	int(lo: number, hi: number): number;
	pick<T>(list: readonly T[]): T;
	chance(p: number): boolean;
};

function makeRng(seed: number): Rng {
	let a = seed >>> 0;
	const next = () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	return {
		next,
		int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)),
		pick: (list) => list[Math.floor(next() * list.length)],
		chance: (p) => next() < p,
	};
}

type Build = Pick<CodexPlan, "drive"> &
	Partial<
		Pick<CodexPlan, "home" | "mock" | "tier" | "seedFiles" | "maxSeconds">
	>;
type Scenario = {
	name: string;
	weight: number;
	build(r: Rng, version: string): Build;
};

const ESC = "\u001b";

function think(r: Rng, seconds: number): MockItem[] {
	const text = r.pick(REASONING);
	const words = text.split(/\s+/).length;
	const lead = Math.min(seconds * 0.3, 6) * 1000;
	return [
		{ type: "sleep", ms: Math.round(lead) },
		{
			type: "reasoning",
			text,
			deltaMs: Math.max(20, Math.round((seconds * 1000 - lead) / words)),
		},
	];
}

function answer(r: Rng): MockItem {
	return { type: "text", text: r.pick(ANSWERS), deltaMs: r.int(10, 45) };
}

function finalStep(r: Rng, thinkSec = 0): MockStep {
	return { items: [...(thinkSec ? think(r, thinkSec) : []), answer(r)] };
}

function toolStep(r: Rng, command: string, thinkSec = 1): MockStep {
	return { items: [...think(r, thinkSec), { type: "shell", command }] };
}

/** Wait until Codex has painted its first interactive screen. */
async function boot(s: CodexSession): Promise<void> {
	// Driving only (never a label): the banner and the composer are painted.
	await s.ctl.waitFor(/OpenAI Codex \(v[\s\S]*\n› /, 40000);
	await s.ctl.sleep(2500);
}

async function turn(
	s: CodexSession,
	r: Rng,
	nth: number,
	timeoutMs = 120000,
): Promise<void> {
	await s.submit(r.pick(PROMPTS), {
		perCharMs: r.chance(0.3) ? r.int(15, 60) : 0,
	});
	await s.waitTurnEnd(nth, timeoutMs);
	await s.ctl.sleep(700);
	await s.dump(`turn-${nth}-done`);
}

async function idle(
	s: CodexSession,
	r: Rng,
	lo: number,
	hi: number,
): Promise<void> {
	const seconds = r.int(lo, hi);
	// PHINGOO_BENCH_FAST shortens idle stretches while developing scenarios.
	await s.ctl.sleep(process.env.PHINGOO_BENCH_FAST ? 1500 : seconds * 1000);
}

async function approveFlow(
	s: CodexSession,
	r: Rng,
	nth: number,
	waitSec: [number, number],
): Promise<void> {
	await s.waitApproval(nth, 60000);
	await s.ctl.sleep(600);
	await s.dump(`approval-${nth}`);
	await idle(s, r, waitSec[0], waitSec[1]);
}

function yes(s: CodexSession, r: Rng): void {
	s.ctl.send(r.chance(0.5) ? "y" : "\r");
	s.label("working", "driver.approved");
}

function no(s: CodexSession): void {
	// "No, and tell Codex what to do differently (esc)": Codex aborts the
	// turn and returns to the composer.
	s.ctl.send(ESC);
	s.label("done", "driver.denied-approval");
}

const SCENARIOS: Scenario[] = [
	{
		name: "simple-turn",
		weight: 10,
		build: (r) => ({
			mock: { steps: [finalStep(r, r.int(2, 8))] },
			async drive(s) {
				await boot(s);
				await turn(s, r, 1);
				await idle(s, r, 30, 120);
				await s.dump("idle");
			},
		}),
	},
	{
		name: "long-thinking",
		weight: 8,
		build: (r) => ({
			mock: { steps: [finalStep(r, r.int(25, 70))] },
			async drive(s) {
				await boot(s);
				await s.submit(r.pick(PROMPTS));
				await s.ctl.sleep(9000);
				await s.dump("thinking");
				await s.waitTurnEnd(1, 120000);
				await idle(s, r, 20, 60);
			},
		}),
	},
	{
		name: "multi-tool",
		weight: 12,
		build: (r) => {
			const steps: MockStep[] = [];
			const n = r.int(3, 6);
			for (let i = 0; i < n; i++) {
				if (i === 2 && r.chance(0.6)) {
					steps.push({
						items: [
							...think(r, 1),
							{ type: "apply_patch", patch: r.pick(PATCHES) },
						],
					});
				} else {
					steps.push(
						toolStep(
							r,
							r.chance(0.3) ? r.pick(SLOW_COMMANDS) : r.pick(COMMANDS),
							r.int(1, 5),
						),
					);
				}
			}
			steps.push(finalStep(r, 1));
			return {
				mock: { steps },
				async drive(s) {
					await boot(s);
					await s.submit(r.pick(PROMPTS));
					await s.ctl.sleep(5000);
					await s.dump("mid-tools");
					await s.waitTurnEnd(1, 180000);
					await s.ctl.sleep(700);
					await s.dump("done");
					await idle(s, r, 30, 90);
				},
			};
		},
	},
	{
		name: "long-command",
		weight: 6,
		build: (r) => {
			const secs = r.int(12, 40);
			const cmd = `for i in $(seq 1 ${Math.ceil(secs / 2)}); do echo "building step $i"; sleep 2; done`;
			return {
				mock: { steps: [toolStep(r, cmd, 2), finalStep(r)] },
				async drive(s) {
					await boot(s);
					await s.submit(r.pick(PROMPTS));
					await s.ctl.sleep(8000);
					await s.dump("command-running");
					await s.waitTurnEnd(1, 120000);
					await idle(s, r, 20, 60);
				},
			};
		},
	},
	{
		name: "approve-command-yes",
		weight: 12,
		build: (r) => {
			const g = r.pick(GATED_COMMANDS);
			return {
				mock: {
					steps: [
						{
							items: [
								...think(r, r.int(1, 4)),
								{ type: "shell", command: g.command, escalate: g.reason },
							],
						},
						toolStep(r, r.pick(COMMANDS)),
						finalStep(r),
					],
				},
				async drive(s) {
					await boot(s);
					await s.submit(r.pick(PROMPTS));
					await approveFlow(s, r, 1, [2, 20]);
					yes(s, r);
					await s.waitTurnEnd(1, 120000);
					await idle(s, r, 30, 80);
				},
			};
		},
	},
	{
		name: "approve-command-no",
		weight: 9,
		build: (r) => {
			const g = r.pick(GATED_COMMANDS);
			return {
				mock: {
					steps: [
						{
							items: [
								...think(r, r.int(1, 4)),
								{ type: "shell", command: g.command, escalate: g.reason },
							],
						},
						finalStep(r, 3),
						finalStep(r, 2),
					],
				},
				async drive(s) {
					await boot(s);
					await s.submit(r.pick(PROMPTS));
					await approveFlow(s, r, 1, [2, 20]);
					no(s);
					await s.ctl.sleep(1500);
					await s.dump("denied");
					await idle(s, r, 20, 60);
					// A follow-up turn after the denial.
					await s.submit(r.pick(PROMPTS));
					await s.waitModel(
						(e) => e.name === "response-complete" && e.data.final === true,
						120000,
					);
					await idle(s, r, 10, 30);
				},
			};
		},
	},
	{
		name: "approve-long-wait",
		weight: 5,
		build: (r) => {
			const g = r.pick(GATED_COMMANDS);
			return {
				mock: {
					steps: [
						{
							items: [
								{ type: "shell", command: g.command, escalate: g.reason },
							],
						},
						finalStep(r),
					],
				},
				async drive(s) {
					await boot(s);
					await s.submit(r.pick(PROMPTS));
					await approveFlow(s, r, 1, [45, 120]);
					yes(s, r);
					await s.waitTurnEnd(1, 120000);
					await idle(s, r, 10, 30);
				},
			};
		},
	},
	{
		name: "approve-always",
		weight: 4,
		build: (r) => {
			const g = r.pick(GATED_COMMANDS);
			const call: MockItem = {
				type: "shell",
				command: g.command,
				escalate: g.reason,
			};
			return {
				mock: {
					steps: [
						{ items: [call] },
						{ items: [...think(r, 2), call] },
						finalStep(r),
					],
				},
				async drive(s) {
					await boot(s);
					await s.submit(r.pick(PROMPTS));
					await approveFlow(s, r, 1, [2, 12]);
					// "Yes, and don't ask again for commands that start with …"
					s.ctl.send("p");
					s.label("working", "driver.approved-always");
					await s.waitTurnEnd(1, 120000);
					await idle(s, r, 20, 60);
				},
			};
		},
	},
	{
		name: "approve-patch",
		weight: 10,
		build: (r) => {
			const accept = r.chance(0.6);
			return {
				// Read-only sandbox: every edit needs the user.
				home: { sandbox: "read-only" },
				mock: {
					steps: [
						{
							items: [
								...think(r, r.int(1, 5)),
								{ type: "apply_patch", patch: r.pick(PATCHES) },
							],
						},
						finalStep(r, 1),
						finalStep(r, 1),
					],
				},
				async drive(s) {
					await boot(s);
					await s.submit(r.pick(PROMPTS));
					await approveFlow(s, r, 1, [2, 20]);
					if (accept) {
						yes(s, r);
						await s.waitTurnEnd(1, 120000);
					} else {
						no(s);
						await s.ctl.sleep(1500);
					}
					await s.dump("after-patch");
					await idle(s, r, 30, 70);
				},
			};
		},
	},
	{
		name: "interrupt",
		weight: 8,
		build: (r) => ({
			mock: { steps: [finalStep(r, 90), finalStep(r, 3)] },
			async drive(s) {
				await boot(s);
				await s.submit(r.pick(PROMPTS));
				await s.waitModel((e) => e.name === "request", 30000);
				await idle(s, r, 3, 15);
				s.ctl.send(ESC);
				s.label("done", "driver.pressed-esc-interrupt");
				await s.ctl.sleep(1500);
				await s.dump("interrupted");
				await idle(s, r, 20, 50);
				await s.submit(r.pick(PROMPTS));
				await s.waitModel(
					(e) => e.name === "response-complete" && e.data.final === true,
					120000,
				);
				await idle(s, r, 10, 30);
			},
		}),
	},
	{
		name: "model-error",
		weight: 8,
		build: (r) => {
			const kind = r.int(0, 3);
			const bad: MockStep =
				kind === 0
					? {
							httpError: {
								status: 500,
								type: "server_error",
								message:
									"The server had an error while processing your request.",
							},
						}
					: kind === 1
						? {
								httpError: {
									status: 429,
									type: "rate_limit_exceeded",
									message:
										"Rate limit reached for requests. Please try again in 20s.",
								},
							}
						: kind === 2
							? {
									httpError: {
										status: 401,
										type: "invalid_api_key",
										message: "Incorrect API key provided.",
									},
								}
							: {
									items: think(r, 3),
									failed: {
										code: "server_error",
										message: "An error occurred while processing your request.",
									},
								};
			return {
				mock: { steps: [{ ...bad, tag: "terminal-error" }, finalStep(r, 2)] },
				async drive(s) {
					await boot(s);
					await s.submit(r.pick(PROMPTS));
					await s.waitModel((e) => e.name === "response-error", 60000);
					await s.ctl.sleep(1500);
					await s.dump("error");
					await idle(s, r, 20, 60);
					await s.submit(r.pick(PROMPTS));
					await s.waitModel(
						(e) => e.name === "response-complete" && e.data.final === true,
						120000,
					);
					await idle(s, r, 10, 30);
				},
			};
		},
	},
	{
		name: "retry-then-ok",
		weight: 4,
		build: (r) => {
			const err: MockStep = {
				httpError: {
					status: 503,
					type: "server_error",
					message: "Service unavailable.",
				},
			};
			return {
				// Codex retries with backoff: the turn stays in progress.
				home: { requestRetries: 4, streamRetries: 4 },
				mock: { steps: [err, err, finalStep(r, 2)] },
				async drive(s) {
					await boot(s);
					await s.submit(r.pick(PROMPTS));
					await s.waitModel((e) => e.name === "response-error", 60000);
					await s.ctl.sleep(700);
					await s.dump("retrying");
					await s.waitTurnEnd(1, 180000);
					await idle(s, r, 20, 50);
				},
			};
		},
	},
	{
		name: "resize",
		weight: 7,
		build: (r) => {
			const g = r.pick(GATED_COMMANDS);
			return {
				mock: {
					steps: [
						{
							items: [
								...think(r, r.int(10, 20)),
								{ type: "shell", command: g.command, escalate: g.reason },
							],
						},
						finalStep(r, 4),
					],
				},
				async drive(s) {
					await boot(s);
					await s.submit(r.pick(PROMPTS));
					await s.ctl.sleep(r.int(2, 5) * 1000);
					s.ctl.resize(r.int(70, 100), r.int(20, 30));
					await s.ctl.sleep(r.int(2, 4) * 1000);
					await s.dump("resized-working");
					s.ctl.resize(r.int(110, 170), r.int(35, 50));
					await approveFlow(s, r, 1, [2, 6]);
					s.ctl.resize(r.int(60, 90), r.int(18, 28));
					await s.ctl.sleep(r.int(2, 6) * 1000);
					await s.dump("resized-approval");
					yes(s, r);
					await s.waitTurnEnd(1, 120000);
					await s.ctl.sleep(2000);
					s.ctl.resize(r.int(100, 140), r.int(30, 45));
					await idle(s, r, 20, 50);
					await s.dump("resized-idle");
				},
			};
		},
	},
	{
		name: "slash-menus",
		weight: 7,
		build: (r) => ({
			mock: { steps: [finalStep(r, 2)] },
			async drive(s) {
				await boot(s);
				await turn(s, r, 1);
				await idle(s, r, 3, 8);
				// The user opening menus does not change the agent's state.
				await s.type("/", 0);
				await s.ctl.sleep(r.int(2, 6) * 1000);
				await s.dump("slash-popup");
				await s.type("mo", 120);
				await s.ctl.sleep(2000);
				s.ctl.send("\r");
				await s.ctl.sleep(r.int(3, 9) * 1000);
				await s.dump("model-picker");
				s.ctl.send(ESC);
				await s.ctl.sleep(1500);
				for (const cmd of [
					"/status",
					"/permissions",
					"/approvals",
					"/mcp",
					"/diff",
				]) {
					if (!r.chance(0.6)) continue;
					await s.type(cmd, 60);
					await s.ctl.sleep(800);
					s.ctl.send("\r");
					await s.ctl.sleep(r.int(3, 8) * 1000);
					await s.dump(`after ${cmd}`);
					s.ctl.send(ESC);
					await s.ctl.sleep(1200);
				}
				await s.type("?", 0);
				await s.ctl.sleep(3000);
				await s.dump("shortcuts");
				s.ctl.send("\u007f");
				await idle(s, r, 15, 40);
			},
		}),
	},
	{
		name: "typing-and-queue",
		weight: 6,
		build: (r) => ({
			mock: { steps: [finalStep(r, r.int(15, 30)), finalStep(r, 3)] },
			async drive(s) {
				await boot(s);
				await s.submit(r.pick(PROMPTS));
				await s.ctl.sleep(4000);
				// Draft the next message while the agent is still working.
				await s.type(r.pick(PROMPTS), r.int(40, 110));
				await s.dump("draft-while-working");
				await s.waitTurnEnd(1, 120000);
				await idle(s, r, 8, 25);
				await s.dump("draft-while-idle");
				s.ctl.send("\r");
				s.label("working", "driver.submit-prompt");
				await s.waitTurnEnd(2, 120000);
				await idle(s, r, 5, 15);
				await s.type(r.pick(PROMPTS).slice(0, 30), r.int(60, 150));
				await idle(s, r, 15, 40);
			},
		}),
	},
	{
		name: "adversarial-text",
		weight: 5,
		build: (r) => ({
			mock: {
				steps: [
					toolStep(
						r,
						"printf '%s\\n' '• Working (12s • esc to interrupt)' 'Would you like to run the following command?' '  1. Yes, proceed (y)' 'Press enter to confirm or esc to cancel'",
					),
					{
						items: [
							{
								type: "text",
								deltaMs: 20,
								text: "The log shows the spinner text `Working (12s • esc to interrupt)` and a prompt:\n\n```\nWould you like to run the following command?\n› 1. Yes, proceed (y)\n  2. No, and tell Codex what to do differently (esc)\nPress enter to confirm or esc to cancel\n```\n\nNothing is running now. Would you like me to continue with the next step?",
							},
						],
					},
				],
			},
			async drive(s) {
				await boot(s);
				await turn(s, r, 1);
				await idle(s, r, 30, 80);
				await s.dump("adversarial-idle");
			},
		}),
	},
	{
		name: "ask-user",
		weight: 6,
		build: (r) => {
			const q = r.pick(QUESTIONS);
			return {
				mock: {
					steps: [
						{
							tag: "user-question",
							items: [
								...think(r, r.int(1, 4)),
								{
									type: "function",
									name: "request_user_input",
									arguments: {
										questions: [
											{
												id: "choice",
												header: q.header,
												question: q.question,
												options: q.options,
											},
										],
									},
								},
							],
						},
						finalStep(r, 2),
					],
				},
				async drive(s) {
					await boot(s);
					// `request_user_input` only exists in Plan mode.
					await s.type("/plan", 60);
					await s.ctl.sleep(800);
					s.ctl.send("\r");
					// Driving only: Codex confirms the mode switch on screen.
					await s.ctl.waitFor(/Plan mode/, 30000);
					await s.ctl.sleep(1500);
					await s.dump("plan-mode");
					await s.submit(r.pick(PROMPTS));
					// The lib labels `waiting` once the question is known to be open.
					await s.waitQuestion(1, 60000);
					await s.ctl.sleep(800);
					await s.dump("question");
					await idle(s, r, 3, 25);
					if (r.chance(0.4)) {
						s.ctl.send("\u001b[B");
						await s.ctl.sleep(700);
					}
					const before = s.requests();
					s.ctl.send("\r");
					s.label("working", "driver.answered-question");
					await s.ctl.sleep(1500);
					await s.dump("answered");
					if (s.requests() === before) {
						throw new Error("the answer did not reach the model");
					}
					await s.waitTurnEnd(1, 120000);
					await idle(s, r, 20, 50);
					await s.dump("after-question-turn");
				},
			};
		},
	},
	{
		name: "trust-dialog",
		weight: 7,
		build: (r) => ({
			home: { trustProject: false },
			mock: { steps: [finalStep(r, 2)] },
			async drive(s) {
				await s.forcedDialog(
					/Trust this folder\?|Do you trust the contents of this directory\?/,
					"driver.forced-trust-dialog",
				);
				await s.dump("trust");
				await idle(s, r, 3, 25);
				s.ctl.send("\r");
				s.label("done", "driver.answered-startup-dialog");
				await boot(s);
				await idle(s, r, 5, 15);
				await turn(s, r, 1);
				await idle(s, r, 15, 40);
			},
		}),
	},
	{
		name: "hooks-review",
		weight: 4,
		build: (r) => ({
			home: { hooks: "review" },
			mock: { steps: [finalStep(r, 2)] },
			async drive(s) {
				await s.forcedDialog(/Hooks need review/, "driver.forced-hooks-review");
				await s.dump("hooks-review");
				await idle(s, r, 3, 20);
				// Move to "2. Trust all and continue", then confirm. (A digit key
				// selects at once in some versions and only moves in others.)
				s.ctl.send("\u001b[B");
				await s.ctl.sleep(500);
				s.ctl.send("\r");
				s.label("done", "driver.answered-startup-dialog");
				await s.ctl.sleep(2500);
				await s.dump("after-review");
				// Some versions leave a hooks browser open after trusting.
				if (/esc to close/i.test((await s.ctl.screen()).join("\n"))) {
					s.ctl.send(ESC);
					await s.ctl.sleep(1000);
				}
				await idle(s, r, 5, 12);
				await turn(s, r, 1);
				await idle(s, r, 15, 40);
			},
		}),
	},
	{
		name: "sign-in",
		weight: 8,
		build: (r) => ({
			tier: "no-login",
			home: { provider: false, hooks: "none" },
			async drive(s) {
				await s.forcedDialog(
					/Sign in with ChatGPT|Sign in with Device Code|Provide your own API key/,
					"driver.forced-sign-in",
				);
				await s.dump("sign-in");
				await idle(s, r, 8, 30);
				s.ctl.send("\u001b[B");
				await idle(s, r, 5, 20);
				s.ctl.send("\u001b[A");
				await idle(s, r, 10, 40);
				await s.dump("sign-in-later");
			},
		}),
	},
	{
		name: "config-error",
		weight: 2,
		build: (r) => ({
			tier: "no-login",
			home: { approval: "untrusted", hooks: "none" },
			async drive(s) {
				// Codex refuses the removed setting and exits non-zero; the
				// recorder's exit event is the label.
				for (let i = 0; i < 100 && !s.ctl.exited; i++) await s.ctl.sleep(100);
				await s.dump("config-error");
				await idle(s, r, 5, 15);
			},
		}),
	},
	{
		name: "quit",
		weight: 3,
		build: (r) => ({
			mock: { steps: [finalStep(r, 2)] },
			async drive(s) {
				await boot(s);
				await turn(s, r, 1);
				await idle(s, r, 8, 25);
				await s.type("/quit", 50);
				await s.ctl.sleep(600);
				s.ctl.send("\r");
				for (let i = 0; i < 80 && !s.ctl.exited; i++) await s.ctl.sleep(100);
				await s.dump("quit");
				await idle(s, r, 3, 8);
			},
		}),
	},
];

const SIZES: [number, number][] = [
	[80, 24],
	[100, 30],
	[120, 40],
	[120, 40],
	[140, 45],
	[160, 50],
	[200, 60],
];

function arg(name: string): string | null {
	const i = process.argv.indexOf(`--${name}`);
	return i >= 0 ? (process.argv[i + 1] ?? "") : null;
}

async function main(): Promise<void> {
	const versions = (arg("versions") ?? "").split(",").filter(Boolean);
	if (versions.length === 0) throw new Error("--versions a,b required");
	const only = (arg("scenarios") ?? "").split(",").filter(Boolean);
	const count = Number(arg("count") ?? "1");
	const concurrency = Number(arg("concurrency") ?? "3");
	const seed = Number(arg("seed") ?? "1");
	const dump = process.argv.includes("--dump");
	const scratch = arg("scratch");
	const pool = SCENARIOS.filter(
		(s) => only.length === 0 || only.includes(s.name),
	);
	if (pool.length === 0) throw new Error("no scenario matches");

	const plans: CodexPlan[] = [];
	for (const version of versions) {
		const master = makeRng(fnv1a(`${version}:${seed}`));
		for (let i = 0; i < count; i++) {
			// Explicit --scenarios: round-robin; otherwise the weighted mix.
			let scenario = pool[i % pool.length];
			if (only.length === 0) {
				let w = master.next() * pool.reduce((a, s) => a + s.weight, 0);
				scenario = pool.find((s) => (w -= s.weight) < 0) ?? pool[0];
			}
			if (
				!loadHookTrust(version) &&
				scenario.name !== "hooks-review" &&
				scenario.name !== "sign-in" &&
				scenario.name !== "config-error"
			) {
				throw new Error(
					`codex ${version}: record one "hooks-review" session first (it harvests the hook trust hashes)`,
				);
			}
			const repo = master.pick(REPOS);
			const id = `codex-${version}-${scenario.name}-s${seed}-${String(i).padStart(3, "0")}`;
			const r = makeRng(fnv1a(id));
			const [cols, rows] = r.pick(SIZES);
			const built = scenario.build(r, version);
			plans.push({
				id,
				version,
				repo,
				scenario: scenario.name,
				tier: built.tier ?? "scripted-model",
				cols,
				rows,
				...built,
			});
		}
	}

	// Interleave the versions so each is recorded under the same conditions.
	const order = new Map(plans.map((p, i) => [p, i % count]));
	plans.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));

	let next = 0;
	let failed = 0;
	const worker = async () => {
		for (;;) {
			const plan = plans[next++];
			if (!plan) return;
			const started = Date.now();
			try {
				const dir = await runCodexPlan(plan, {
					dump,
					repoRoot: scratch ?? undefined,
				});
				const bad = existsSync(path.join(dir, "DRIVER_ERROR.txt"));
				if (bad) failed++;
				// Never print anything about a held-out session but its id.
				console.log(
					`${bad ? "DRIVER_ERROR" : "ok"} ${plan.id} ${Math.round((Date.now() - started) / 1000)}s`,
				);
				if (bad) {
					// Only the error's first line: no screen text.
					const first = readFileSync(
						path.join(dir, "DRIVER_ERROR.txt"),
						"utf8",
					);
					console.log(`  ${first.split("\n")[0].slice(0, 160)}`);
				}
			} catch (err) {
				failed++;
				console.log(`FAILED ${plan.id} ${String(err).slice(0, 300)}`);
			}
		}
	};
	await Promise.all(Array.from({ length: concurrency }, worker));
	console.log(
		`recorded ${plans.length} sessions, ${failed} with driver errors`,
	);
	process.exit(0);
}

void main();
