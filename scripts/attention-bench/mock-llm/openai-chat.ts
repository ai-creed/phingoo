// Scripted stand-in for an OpenAI-compatible Chat Completions API
// (`POST …/chat/completions`, streamed or not, plus `GET …/models`).
// Point a CLI's base URL at `${server.origin}/v1`. See `scenario.ts`.
import {
	createServer,
	type IncomingMessage,
	type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import {
	type MockServer,
	type MockServerOptions,
	type MockStep,
	ScenarioRunner,
	offeredTools,
	parseJson,
	readBody,
	sleep,
	stepKind,
	wordChunks,
} from "./scenario.js";

function sendJson(res: ServerResponse, status: number, body: unknown): void {
	const text = JSON.stringify(body);
	res.writeHead(status, {
		"content-type": "application/json",
		"content-length": Buffer.byteLength(text),
	});
	res.end(text);
}

function modelList(): unknown {
	const ids = ["scripted-model", "gpt-4o", "gpt-4o-mini", "gpt-4.1"];
	return {
		object: "list",
		data: ids.map((id) => ({
			id,
			object: "model",
			created: 1700000000,
			owned_by: "phingoo-bench",
		})),
	};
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
	const base = { n, step: index, aux, url, kind, tag: step.tag };
	const tools = step.toolCalls?.map((c) => c.name);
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
		const message =
			step.error?.message ?? step.rateLimit?.message ?? "Rate limit exceeded";
		const headers: Record<string, string> = {};
		if (step.rateLimit) {
			headers["retry-after"] = String(step.rateLimit.retryAfterSec);
		}
		const text = JSON.stringify({
			error: {
				message,
				type:
					step.error?.type ??
					(step.rateLimit ? "rate_limit_error" : "invalid_request_error"),
				code: step.rateLimit ? "rate_limit_exceeded" : null,
			},
		});
		res.writeHead(status, {
			...headers,
			"content-type": "application/json",
			"content-length": Buffer.byteLength(text),
		});
		res.end(text);
		runner.emit("error", { ...base, status });
		return;
	}

	const id = `chatcmpl-mock${n}`;
	const model = typeof body.model === "string" ? body.model : "scripted-model";
	const created = Math.floor(Date.now() / 1000);
	const toolCalls = (step.toolCalls ?? []).map((c, i) => ({
		id: `call_mock_${n}_${i}`,
		type: "function" as const,
		function: { name: c.name, arguments: JSON.stringify(c.args) },
	}));
	const finish = toolCalls.length ? "tool_calls" : "stop";
	const usage = {
		prompt_tokens: 100,
		completion_tokens: 20,
		total_tokens: 120,
	};

	if (body.stream !== true) {
		runner.emit("response-start", { ...base, tools });
		sendJson(res, 200, {
			id,
			object: "chat.completion",
			created,
			model,
			choices: [
				{
					index: 0,
					message: {
						role: "assistant",
						content: step.text ?? (toolCalls.length ? null : ""),
						...(toolCalls.length ? { tool_calls: toolCalls } : {}),
					},
					finish_reason: finish,
				},
			],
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
	const chunk = (delta: unknown, finishReason: string | null = null) =>
		res.write(
			`data: ${JSON.stringify({
				id,
				object: "chat.completion.chunk",
				created,
				model,
				choices: [{ index: 0, delta, finish_reason: finishReason }],
			})}\n\n`,
		);
	chunk({ role: "assistant", content: "" });
	runner.emit("response-start", { ...base, tools });
	await streamText(
		step,
		aux,
		(piece, slot) =>
			chunk(
				slot === "reasoning"
					? { reasoning_content: piece }
					: { content: piece },
			),
		() => aborted,
	);
	toolCalls.forEach((call, i) => {
		chunk({
			tool_calls: [
				{
					index: i,
					id: call.id,
					type: "function",
					function: { name: call.function.name, arguments: "" },
				},
			],
		});
		chunk({
			tool_calls: [
				{ index: i, function: { arguments: call.function.arguments } },
			],
		});
	});
	chunk({}, finish);
	const streamOptions = body.stream_options as
		| { include_usage?: boolean }
		| undefined;
	if (streamOptions?.include_usage) {
		res.write(
			`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [], usage })}\n\n`,
		);
	}
	res.write("data: [DONE]\n\n");
	res.end();
	runner.emit("response-end", { ...base, tools, aborted });
}

/** Stream a step's reasoning and text word by word over `streamMs`. */
export async function streamText(
	step: MockStep,
	aux: boolean,
	write: (piece: string, slot: "reasoning" | "text") => void,
	isAborted: () => boolean,
): Promise<void> {
	const reasoning = wordChunks(step.reasoning ?? "");
	const text = wordChunks(step.text ?? "");
	const total = reasoning.length + text.length;
	const gap = aux || total === 0 ? 0 : (step.streamMs ?? 0) / total;
	for (const piece of reasoning) {
		if (isAborted()) return;
		write(piece, "reasoning");
		if (gap > 0) await sleep(gap);
	}
	for (const piece of text) {
		if (isAborted()) return;
		write(piece, "text");
		if (gap > 0) await sleep(gap);
	}
}

export async function startOpenAiChatMock(
	opts: MockServerOptions,
): Promise<MockServer> {
	const runner = new ScenarioRunner(opts);
	const server = createServer((req, res) => {
		const url = req.url ?? "/";
		if (req.method === "POST" && /\/chat\/completions(?:\?|$)/.test(url)) {
			respond(runner, req, res, url).catch(() => res.destroy());
			return;
		}
		if (req.method === "GET" && /\/models(?:\?|$)/.test(url)) {
			sendJson(res, 200, modelList());
			return;
		}
		void readBody(req).then(() => {
			runner.emit("error", { n: 0, step: null, aux: true, url, status: 404 });
			sendJson(res, 404, {
				error: {
					message: `mock: no route ${req.method} ${url}`,
					type: "not_found",
				},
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
