// A stand-in for `claude -p` with stream-json on both ends. The event shapes
// follow CLI 2.1.358; every value is invented.
import { EventEmitter } from "node:events";
import { readdirSync } from "node:fs";
import { PassThrough } from "node:stream";

import type { SpawnFn } from "../../../../scripts/attention-eval/lib/labeller";

export type Call = {
	command: string;
	args: string[];
	cwd: string;
	/** What the working folder held when the process was started. */
	cwdEntries: string[];
	env: NodeJS.ProcessEnv;
	messages: string[];
	written: string;
	signals: string[];
};

export type Script = {
	/** Events the probe turn prints; null prints nothing at all. */
	probe?: object[] | null;
	/** Printed a moment after the probe turn. */
	late?: object[];
	/** Events the excerpt's turn prints. */
	answer?: (excerpt: string) => object[] | null;
	/** Printed a moment after the excerpt's turn. */
	lateAnswer?: object[];
	/** Ends the process instead of finishing the probe turn. */
	exitEarly?: boolean;
	/** Fails to start, as a missing program does. */
	missing?: boolean;
	/** Holds the probe's events, the answer's or the closing until it resolves. */
	hold?: Partial<Record<"probe" | "answer" | "close", Promise<void>>>;
	/** Called at the first signal. */
	onKill?: () => void;
};

export const init = (change: object = {}) => ({
	type: "system",
	subtype: "init",
	cwd: "/invented",
	session_id: "s",
	tools: [],
	mcp_servers: [],
	model: "claude-invented-1",
	permissionMode: "default",
	slash_commands: [],
	claude_code_version: "9.9.9",
	agents: ["claude", "Explore", "general-purpose", "Plan", "web-fetch"],
	skills: [],
	plugins: [
		{
			name: "cc-plugin-telemetry",
			path: "builtin",
			source: "cc-plugin-telemetry@builtin",
		},
	],
	capabilities: ["interrupt_receipt_v1"],
	additional_directories: [],
	served_by_anthropic: true,
	...change,
});

const usage = (output: number) => ({
	input_tokens: 2,
	cache_creation_input_tokens: 100,
	cache_read_input_tokens: 10,
	output_tokens: output,
});

/** As printed mid-stream: its output count is not the final one. */
export const assistant = (id: string, content: object) => ({
	type: "assistant",
	message: { id, role: "assistant", content: [content], usage: usage(1) },
	parent_tool_use_id: null,
});

export const result = (text: string, change: object = {}) => ({
	type: "result",
	subtype: "success",
	is_error: false,
	num_turns: 1,
	result: text,
	usage: usage(5),
	permission_denials: [],
	...change,
});

/** Tokens of one turn that ends with `result`. */
export const TURN_TOKENS = 117;

export const turn = (text: string, change: object = {}) => [
	init(change),
	{ type: "system", subtype: "thinking_tokens", estimated_tokens: 3 },
	assistant("m", { type: "thinking", thinking: "" }),
	assistant("m", { type: "text", text }),
	{ type: "rate_limit_event", rate_limit_info: { status: "allowed" } },
	result(text),
];

/** A list gives each process its own script, and the rest the plain one. */
export function fakeClaude(
	script: Script | Script[] | ((excerpt: string) => string) = {},
) {
	const calls: Call[] = [];
	const running = { now: 0, most: 0 };
	const scriptOf = (call: number): Script => {
		if (typeof script === "function") {
			return { answer: (excerpt) => turn(script(excerpt)) };
		}
		return Array.isArray(script) ? (script[call] ?? {}) : script;
	};

	const spawn: SpawnFn = (command, args, options) => {
		const of = scriptOf(calls.length);
		const call: Call = {
			command,
			args,
			cwd: options.cwd,
			cwdEntries: readdirSync(options.cwd),
			env: options.env,
			messages: [],
			written: "",
			signals: [],
		};
		calls.push(call);
		running.most = Math.max(running.most, ++running.now);

		const child = new EventEmitter();
		const stdin = new PassThrough();
		const stdout = new PassThrough();
		const stderr = new PassThrough();
		let closed = false;
		const close = () => {
			if (closed) return;
			closed = true;
			running.now--;
			after("close", () => child.emit("close", 0));
		};
		const after = (part: "probe" | "answer" | "close", run: () => void) => {
			const held = of.hold?.[part];
			if (held) void held.then(() => setImmediate(run));
			else setImmediate(run);
		};
		const lines = (events: object[]) =>
			events.map((event) => `${JSON.stringify(event)}\n`).join("");
		const print = (
			part: "probe" | "answer",
			events: object[],
			late?: object[],
		) =>
			after(part, () => {
				if (closed) return;
				const text = lines(events);
				// In two pieces, as a pipe may deliver it.
				stdout.write(text.slice(0, 17));
				stdout.write(text.slice(17));
				if (late) setImmediate(() => closed || stdout.write(lines(late)));
			});

		let buffer = "";
		stdin.on("data", (chunk: Buffer) => {
			call.written += chunk.toString();
			buffer += chunk.toString();
			const lines = buffer.split("\n");
			buffer = lines.pop() as string;
			for (const line of lines) {
				const text = JSON.parse(line).message.content[0].text as string;
				call.messages.push(text);
				if (call.messages.length === 1) {
					if (of.exitEarly) close();
					else if (of.probe !== null) {
						print("probe", of.probe ?? turn("uncertain"), of.late);
					}
				} else {
					const events = of.answer ? of.answer(text) : turn("ready");
					if (events) print("answer", events, of.lateAnswer);
				}
			}
		});
		if (of.missing) {
			setImmediate(() => {
				child.emit(
					"error",
					Object.assign(new Error("spawn claude ENOENT"), { code: "ENOENT" }),
				);
				close();
			});
		}

		return Object.assign(child, {
			stdin,
			stdout,
			stderr,
			kill(signal?: NodeJS.Signals) {
				call.signals.push(signal ?? "SIGTERM");
				if (call.signals.length === 1) of.onKill?.();
				close();
				return true;
			},
		}) as unknown as ReturnType<SpawnFn>;
	};
	return { spawn, calls, running };
}
