// Scripted stand-in for the Anthropic Messages API (`POST /v1/messages`,
// streamed or not, plus `count_tokens` and `GET /v1/models`). Point a CLI's
// Anthropic base URL at `server.origin`. See `scenario.ts`.
import {
	createServer,
	type IncomingMessage,
	type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { streamText } from "./openai-chat.js";
import {
	type MockServer,
	type MockServerOptions,
	ScenarioRunner,
	offeredTools,
	parseJson,
	readBody,
	sleep,
	stepKind,
} from "./scenario.js";

function sendJson(res: ServerResponse, status: number, body: unknown): void {
	const text = JSON.stringify(body);
	res.writeHead(status, {
		"content-type": "application/json",
		"content-length": Buffer.byteLength(text),
	});
	res.end(text);
}

async function respond(
	runner: ScenarioRunner,
	req: IncomingMessage,
	res: ServerResponse,
	url: string,
): Promise<void> {
	const body = parseJson(await readBody(req));
	const { n, step, index, aux } = runner.take(body, url);
	const kind = stepKind(step);
	const tools = step.toolCalls?.map((c) => c.name);
	const base = { n, step: index, aux, url, kind, tag: step.tag };
	runner.emit("request", { ...base, tools, offered: offeredTools(body) });
	let aborted = false;
	res.on("close", () => {
		if (!res.writableFinished) aborted = true;
	});
	if (!aux && step.thinkMs) await sleep(step.thinkMs);
	if (aborted) {
		runner.emit("response-end", { ...base, aborted: true });
		return;
	}

	if (step.error || step.rateLimit) {
		const status = step.error?.status ?? 429;
		const text = JSON.stringify({
			type: "error",
			error: {
				type:
					step.error?.type ??
					(step.rateLimit ? "rate_limit_error" : "invalid_request_error"),
				message:
					step.error?.message ??
					step.rateLimit?.message ??
					"Rate limit exceeded",
			},
		});
		res.writeHead(status, {
			"content-type": "application/json",
			"content-length": Buffer.byteLength(text),
			...(step.rateLimit
				? { "retry-after": String(step.rateLimit.retryAfterSec) }
				: {}),
		});
		res.end(text);
		runner.emit("error", { ...base, status });
		return;
	}

	const id = `msg_mock${n}`;
	const model = typeof body.model === "string" ? body.model : "scripted-model";
	const calls = (step.toolCalls ?? []).map((c, i) => ({
		type: "tool_use" as const,
		id: `toolu_mock_${n}_${i}`,
		name: c.name,
		input: c.args,
	}));
	const stopReason = calls.length ? "tool_use" : "end_turn";
	const usage = { input_tokens: 100, output_tokens: 20 };

	if (body.stream !== true) {
		runner.emit("response-start", { ...base, tools });
		sendJson(res, 200, {
			id,
			type: "message",
			role: "assistant",
			model,
			content: [
				...(step.text ? [{ type: "text", text: step.text }] : []),
				...calls,
			],
			stop_reason: stopReason,
			stop_sequence: null,
			usage,
		});
		runner.emit("response-end", { ...base, tools, aborted: false });
		return;
	}

	res.writeHead(200, {
		"content-type": "text/event-stream",
		"cache-control": "no-cache",
		connection: "keep-alive",
	});
	const sse = (event: string, data: unknown) =>
		res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
	sse("message_start", {
		type: "message_start",
		message: {
			id,
			type: "message",
			role: "assistant",
			model,
			content: [],
			stop_reason: null,
			stop_sequence: null,
			usage: { input_tokens: usage.input_tokens, output_tokens: 1 },
		},
	});
	runner.emit("response-start", { ...base, tools });
	let block = 0;
	if (step.text) {
		sse("content_block_start", {
			type: "content_block_start",
			index: block,
			content_block: { type: "text", text: "" },
		});
		await streamText(
			{ ...step, reasoning: undefined },
			aux,
			(piece) =>
				sse("content_block_delta", {
					type: "content_block_delta",
					index: block,
					delta: { type: "text_delta", text: piece },
				}),
			() => aborted,
		);
		sse("content_block_stop", { type: "content_block_stop", index: block });
		block++;
	}
	for (const call of calls) {
		sse("content_block_start", {
			type: "content_block_start",
			index: block,
			content_block: {
				type: "tool_use",
				id: call.id,
				name: call.name,
				input: {},
			},
		});
		sse("content_block_delta", {
			type: "content_block_delta",
			index: block,
			delta: {
				type: "input_json_delta",
				partial_json: JSON.stringify(call.input),
			},
		});
		sse("content_block_stop", { type: "content_block_stop", index: block });
		block++;
	}
	sse("message_delta", {
		type: "message_delta",
		delta: { stop_reason: stopReason, stop_sequence: null },
		usage: { output_tokens: usage.output_tokens },
	});
	sse("message_stop", { type: "message_stop" });
	res.end();
	runner.emit("response-end", { ...base, tools, aborted });
}

export async function startAnthropicMock(
	opts: MockServerOptions,
): Promise<MockServer> {
	const runner = new ScenarioRunner(opts);
	const server = createServer((req, res) => {
		const url = req.url ?? "/";
		if (req.method === "POST" && /\/messages\/count_tokens(?:\?|$)/.test(url)) {
			void readBody(req).then(() => sendJson(res, 200, { input_tokens: 100 }));
			return;
		}
		if (req.method === "POST" && /\/messages(?:\?|$)/.test(url)) {
			respond(runner, req, res, url).catch(() => res.destroy());
			return;
		}
		if (req.method === "GET" && /\/models(?:\?|$)/.test(url)) {
			sendJson(res, 200, {
				data: [
					{
						type: "model",
						id: "claude-sonnet-4-5",
						display_name: "Scripted model",
						created_at: "2025-01-01T00:00:00Z",
					},
				],
				has_more: false,
			});
			return;
		}
		void readBody(req).then(() => {
			runner.emit("error", { n: 0, step: null, aux: true, url, status: 404 });
			sendJson(res, 404, {
				type: "error",
				error: { type: "not_found_error", message: `mock: no route ${url}` },
			});
		});
	});
	await new Promise<void>((resolve) =>
		server.listen(opts.port ?? 0, "127.0.0.1", resolve),
	);
	const port = (server.address() as AddressInfo).port;
	return {
		port,
		origin: `http://127.0.0.1:${port}`,
		events: runner.events,
		onEvent: (l) => runner.onEvent(l),
		waitFor: (m, t) => runner.waitFor(m, t),
		close: () =>
			new Promise<void>((resolve) => {
				server.closeAllConnections();
				server.close(() => resolve());
			}),
	};
}
