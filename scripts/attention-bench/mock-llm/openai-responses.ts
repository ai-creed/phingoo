// Scripted stand-in for the OpenAI Responses API, for recording tier
// `scripted-model` sessions of the real Codex CLI without a login.
//
// Codex is pointed here through a custom `model_providers` entry
// (`base_url = "http://127.0.0.1:<port>/v1"`, `wire_api = "responses"`).
// Every POST …/responses consumes the next step of the scenario script and
// is answered as a server-sent-event stream. The server appends
// `{ts, kind:"model", name, data}` lines to the session's events.jsonl when a
// request arrives and when its response ends, so ground truth comes from the
// model side of the conversation, never from the screen.
import { appendFileSync } from "node:fs";
import {
	createServer,
	type IncomingMessage,
	type Server,
	type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";

/** One output item the scripted model produces, in order. */
export type MockItem =
	/** Reasoning summary, streamed in word chunks `deltaMs` apart. */
	| { type: "reasoning"; text: string; deltaMs?: number }
	/** Assistant message, streamed in word chunks `deltaMs` apart. */
	| { type: "text"; text: string; deltaMs?: number }
	/** A shell command, mapped onto whichever shell tool Codex offered. */
	| { type: "shell"; command: string; escalate?: string }
	/** A patch in Codex's `*** Begin Patch` envelope. */
	| { type: "apply_patch"; patch: string }
	/** Any other function tool, verbatim. */
	| { type: "function"; name: string; arguments: Record<string, unknown> }
	/** Silence on the wire (the model "thinking" without output). */
	| { type: "sleep"; ms: number };

export type MockStep = {
	items?: MockItem[];
	/** Answer with this HTTP status and an OpenAI-style error body instead. */
	httpError?: { status: number; type: string; message: string };
	/** End the stream with `response.failed` carrying this error. */
	failed?: { code: string; message: string };
	/** Drop the connection mid-stream after the items (no terminal event). */
	disconnect?: boolean;
	/** Free-form tag copied into this step's events (e.g. "terminal-error"). */
	tag?: string;
};

export type MockScenario = {
	steps: MockStep[];
	/** Used when the script runs out (keeps Codex from hanging). */
	fallback?: MockStep;
};

export type MockServer = {
	port: number;
	baseUrl: string;
	/** Number of /responses requests received so far. */
	requests(): number;
	/** Tool names Codex offered in its most recent request. */
	offeredTools(): string[];
	close(): Promise<void>;
};

type OfferedTool = { type: string; name: string };

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function readBody(req: IncomingMessage): Promise<string> {
	return new Promise((resolve) => {
		const chunks: Buffer[] = [];
		req.on("data", (c: Buffer) => chunks.push(c));
		req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
		req.on("error", () => resolve(""));
	});
}

function collectTools(list: unknown, out: OfferedTool[]): void {
	if (!Array.isArray(list)) return;
	for (const t of list) {
		const o = t as { type?: unknown; name?: unknown; tools?: unknown };
		const type = typeof o.type === "string" ? o.type : "?";
		// Newer Codex groups tools into namespaces: flatten them.
		if (type === "namespace") collectTools(o.tools, out);
		else out.push({ type, name: typeof o.name === "string" ? o.name : type });
	}
}

/**
 * Tools Codex offered: the classic top-level `tools` array, plus (newer
 * versions) `additional_tools` items inside `input`.
 */
function parseTools(body: unknown): OfferedTool[] {
	const b = body as { tools?: unknown; input?: unknown } | null;
	const out: OfferedTool[] = [];
	collectTools(b?.tools, out);
	if (Array.isArray(b?.input)) {
		for (const item of b.input) {
			const o = item as { type?: unknown; tools?: unknown };
			if (o.type === "additional_tools") collectTools(o.tools, out);
		}
	}
	return out;
}

/**
 * A side request that must not consume a scenario step: Codex asks for a
 * structured-output thread title next to the first turn.
 */
function auxReply(body: unknown): string | null {
	const format = (body as { text?: { format?: { type?: unknown } } } | null)
		?.text?.format;
	if (format?.type !== "json_schema") return null;
	return JSON.stringify({ title: "Scripted bench task" });
}

/** Short description of the newest input item, for the event log. */
function lastInputSummary(body: unknown): string | null {
	const input = (body as { input?: unknown } | null)?.input;
	if (!Array.isArray(input) || input.length === 0) return null;
	const last = input[input.length - 1] as { type?: unknown; role?: unknown };
	const type = typeof last.type === "string" ? last.type : "?";
	return typeof last.role === "string" ? `${type}:${last.role}` : type;
}

/**
 * Translate a scripted shell command into the tool Codex offered. Codex has
 * shipped `shell` (argv array), `shell_command` (string), `local_shell` and
 * `exec_command` (unified exec) over time; the request says which is live.
 */
function shellCall(
	tools: OfferedTool[],
	command: string,
	escalate: string | undefined,
	callId: string,
): Record<string, unknown> {
	const has = (n: string) => tools.some((t) => t.name === n);
	const extra = escalate
		? { sandbox_permissions: "require_escalated", justification: escalate }
		: {};
	if (has("exec_command")) {
		return fn(callId, "exec_command", { cmd: command, ...extra });
	}
	if (has("exec")) {
		// "Code mode": the only top-level tool is `exec`, which runs
		// JavaScript that calls the nested tools.
		return codeModeCall(
			callId,
			`const r = await tools.exec_command(${JSON.stringify({ cmd: command, ...extra })});\ntext(r);`,
		);
	}
	if (has("shell_command")) {
		return fn(callId, "shell_command", { command, ...extra });
	}
	if (has("local_shell") && !has("shell")) {
		return {
			type: "local_shell_call",
			id: `ls_${callId}`,
			call_id: callId,
			status: "completed",
			action: { type: "exec", command: ["bash", "-lc", command] },
		};
	}
	return fn(callId, "shell", { command: ["bash", "-lc", command], ...extra });
}

function fn(
	callId: string,
	name: string,
	args: Record<string, unknown>,
): Record<string, unknown> {
	return {
		type: "function_call",
		id: `fc_${callId}`,
		call_id: callId,
		name,
		arguments: JSON.stringify(args),
	};
}

function codeModeCall(callId: string, source: string): Record<string, unknown> {
	return {
		type: "custom_tool_call",
		id: `ctc_${callId}`,
		call_id: callId,
		name: "exec",
		input: source,
	};
}

function patchCall(
	tools: OfferedTool[],
	patch: string,
	callId: string,
): Record<string, unknown> {
	const tool = tools.find((t) => t.name === "apply_patch");
	if (!tool && tools.some((t) => t.name === "exec")) {
		return codeModeCall(
			callId,
			`text(await tools.apply_patch(${JSON.stringify(patch)}));`,
		);
	}
	if (tool && tool.type === "function") {
		return fn(callId, "apply_patch", { input: patch });
	}
	return {
		type: "custom_tool_call",
		id: `ctc_${callId}`,
		call_id: callId,
		name: "apply_patch",
		input: patch,
	};
}

/** A complete one-message response, sent at once (aux requests). */
function sse(res: ServerResponse, text: string, responseId: string): void {
	res.writeHead(200, { "content-type": "text/event-stream" });
	const item = {
		type: "message",
		id: `msg_${responseId}`,
		role: "assistant",
		content: [{ type: "output_text", text, annotations: [] }],
	};
	const events: [string, Record<string, unknown>][] = [
		["response.created", { response: { id: responseId } }],
		["response.output_item.done", { output_index: 0, item }],
		[
			"response.completed",
			{
				response: {
					id: responseId,
					status: "completed",
					usage: {
						input_tokens: 200,
						input_tokens_details: { cached_tokens: 0 },
						output_tokens: 8,
						output_tokens_details: { reasoning_tokens: 0 },
						total_tokens: 208,
					},
				},
			},
		],
	];
	for (const [type, data] of events) {
		res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
	}
	res.end();
}

function chunks(text: string): string[] {
	return text.match(/\S+\s*/g) ?? [text];
}

export async function startMockResponses(opts: {
	scenario: MockScenario;
	eventsFile: string | null;
	port?: number;
	/** Extra sink for tests. */
	onEvent?: (name: string, data: unknown) => void;
}): Promise<MockServer> {
	let count = 0;
	let auxCount = 0;
	let offered: OfferedTool[] = [];
	const log = (name: string, data: unknown) => {
		opts.onEvent?.(name, data);
		if (!opts.eventsFile) return;
		appendFileSync(
			opts.eventsFile,
			`${JSON.stringify({ ts: Date.now(), kind: "model", name, data })}\n`,
		);
	};

	async function respond(
		req: IncomingMessage,
		res: ServerResponse,
	): Promise<void> {
		const raw = await readBody(req);
		let body: unknown = null;
		try {
			body = JSON.parse(raw);
		} catch {
			body = null;
		}
		const aux = auxReply(body);
		if (aux !== null) {
			auxCount++;
			log("aux-request", { n: auxCount });
			sse(res, aux, `resp_mock_aux_${auxCount}`);
			return;
		}
		const index = count++;
		if (process.env.MOCK_RESPONSES_DUMP) {
			appendFileSync(process.env.MOCK_RESPONSES_DUMP, `${req.url} ${raw}\n`);
		}
		offered = parseTools(body);
		const step: MockStep = opts.scenario.steps[index] ??
			opts.scenario.fallback ?? {
				items: [{ type: "text", text: "Done." }],
			};
		log("request", {
			index,
			lastInput: lastInputSummary(body),
			tools: offered.map((t) => t.name),
			scripted: index < opts.scenario.steps.length,
		});

		if (step.httpError) {
			res.writeHead(step.httpError.status, {
				"content-type": "application/json",
			});
			res.end(
				JSON.stringify({
					error: {
						type: step.httpError.type,
						code: step.httpError.type,
						message: step.httpError.message,
					},
				}),
			);
			log("response-error", {
				index,
				http: step.httpError.status,
				tag: step.tag,
			});
			return;
		}

		res.writeHead(200, {
			"content-type": "text/event-stream",
			"cache-control": "no-cache",
			connection: "keep-alive",
		});
		let aborted = false;
		res.on("close", () => {
			if (!res.writableEnded) aborted = true;
		});
		const send = (type: string, data: Record<string, unknown>) => {
			if (aborted) return;
			res.write(
				`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`,
			);
		};
		const responseId = `resp_mock_${index}`;
		send("response.created", { response: { id: responseId } });

		const toolCalls: string[] = [];
		let outputIndex = 0;
		for (const [i, item] of (step.items ?? []).entries()) {
			if (aborted) break;
			const id = `${index}_${i}`;
			if (item.type === "sleep") {
				await sleep(item.ms);
				continue;
			}
			if (item.type === "reasoning") {
				const itemId = `rs_${id}`;
				send("response.output_item.added", {
					output_index: outputIndex,
					item: { type: "reasoning", id: itemId, summary: [] },
				});
				send("response.reasoning_summary_part.added", {
					item_id: itemId,
					output_index: outputIndex,
					summary_index: 0,
					part: { type: "summary_text", text: "" },
				});
				for (const delta of chunks(item.text)) {
					if (aborted) break;
					send("response.reasoning_summary_text.delta", {
						item_id: itemId,
						output_index: outputIndex,
						summary_index: 0,
						delta,
					});
					await sleep(item.deltaMs ?? 40);
				}
				send("response.output_item.done", {
					output_index: outputIndex,
					item: {
						type: "reasoning",
						id: itemId,
						summary: [{ type: "summary_text", text: item.text }],
						encrypted_content: null,
					},
				});
			} else if (item.type === "text") {
				const itemId = `msg_${id}`;
				send("response.output_item.added", {
					output_index: outputIndex,
					item: { type: "message", id: itemId, role: "assistant", content: [] },
				});
				send("response.content_part.added", {
					item_id: itemId,
					output_index: outputIndex,
					content_index: 0,
					part: { type: "output_text", text: "", annotations: [] },
				});
				for (const delta of chunks(item.text)) {
					if (aborted) break;
					send("response.output_text.delta", {
						item_id: itemId,
						output_index: outputIndex,
						content_index: 0,
						delta,
					});
					await sleep(item.deltaMs ?? 25);
				}
				send("response.output_item.done", {
					output_index: outputIndex,
					item: {
						type: "message",
						id: itemId,
						role: "assistant",
						content: [
							{ type: "output_text", text: item.text, annotations: [] },
						],
					},
				});
			} else {
				const callId = `call_${id}`;
				const call =
					item.type === "shell"
						? shellCall(offered, item.command, item.escalate, callId)
						: item.type === "apply_patch"
							? patchCall(offered, item.patch, callId)
							: fn(callId, item.name, item.arguments);
				toolCalls.push(
					typeof call.name === "string" ? call.name : String(call.type),
				);
				send("response.output_item.added", {
					output_index: outputIndex,
					item: call,
				});
				send("response.output_item.done", {
					output_index: outputIndex,
					item: call,
				});
			}
			outputIndex++;
		}

		if (aborted) {
			log("response-aborted", { index });
			return;
		}
		if (step.disconnect) {
			res.destroy();
			log("response-error", { index, disconnect: true, tag: step.tag });
			return;
		}
		if (step.failed) {
			send("response.failed", {
				response: { id: responseId, status: "failed", error: step.failed },
			});
			res.end();
			log("response-error", { index, failed: step.failed.code, tag: step.tag });
			return;
		}
		send("response.completed", {
			response: {
				id: responseId,
				status: "completed",
				usage: {
					input_tokens: 1200 + index * 150,
					input_tokens_details: { cached_tokens: 0 },
					output_tokens: 90,
					output_tokens_details: { reasoning_tokens: 30 },
					total_tokens: 1290 + index * 150,
				},
			},
		});
		res.end();
		// `final` = the model asked for no tool, so Codex ends the turn here.
		log("response-complete", {
			index,
			toolCalls,
			final: toolCalls.length === 0,
			tag: step.tag,
		});
	}

	const server: Server = createServer((req, res) => {
		const url = req.url ?? "";
		if (req.method === "POST" && /\/responses(?:\?|$)/.test(url)) {
			void respond(req, res);
			return;
		}
		if (req.method === "GET" && /\/models(?:\?|$)/.test(url)) {
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ object: "list", data: [], models: [] }));
			return;
		}
		log("other-request", { method: req.method, url });
		void readBody(req).then(() => {
			res.writeHead(404, { "content-type": "application/json" });
			res.end(JSON.stringify({ error: { message: "not found" } }));
		});
	});
	await new Promise<void>((resolve) =>
		server.listen(opts.port ?? 0, "127.0.0.1", resolve),
	);
	const port = (server.address() as AddressInfo).port;
	return {
		port,
		baseUrl: `http://127.0.0.1:${port}/v1`,
		requests: () => count,
		offeredTools: () => offered.map((t) => t.name),
		close: () =>
			new Promise<void>((resolve) => {
				server.closeAllConnections();
				server.close(() => resolve());
			}),
	};
}
