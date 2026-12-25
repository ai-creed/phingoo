// Scripted stand-in for the Gemini API (`generativelanguage.googleapis.com`),
// used to record `scripted-model` sessions of the REAL Gemini CLI binary with
// no Google login. Point the CLI at it with
//
//   GOOGLE_GEMINI_BASE_URL=http://127.0.0.1:<port>  GEMINI_API_KEY=<anything>
//
// It implements just enough of the wire protocol for the CLI's agent loop:
//   POST /v1beta/models/<m>:streamGenerateContent?alt=sse   (the turn itself)
//   POST /v1beta/models/<m>:generateContent                 (utility calls)
//   POST /v1beta/models/<m>:countTokens
//
// Each request that carries tool declarations and asks for no JSON schema
// (= a main agent request) consumes the next step of the scenario script
// (`scenario.ts`, shared with the other scripted servers); the CLI's utility
// calls never do. Every request and response is appended to the session's
// events.jsonl as a `model` event, so ground truth comes from the model
// server, not from the screen. `rateLimit` steps answer 429
// RESOURCE_EXHAUSTED with a daily-quota QuotaFailure unless a message is set.
import {
	createServer,
	type IncomingMessage,
	type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import {
	type MockServer,
	type MockServerOptions,
	ScenarioRunner,
	parseJson,
	readBody,
	sleep,
	stepKind,
	wordChunks,
} from "./scenario.js";

type JsonSchema = {
	type?: string;
	properties?: Record<string, JsonSchema>;
	items?: JsonSchema;
	enum?: unknown[];
};

// The CLI's utility calls ask for JSON matching a schema (next-speaker check,
// model routing, loop detection, edit correction, ...). Answer with the most
// boring valid value so none of them changes the scripted flow.
const UTILITY_ANSWERS: Record<string, unknown> = {
	next_speaker: "user",
	model_choice: "flash",
	complexity_score: 10,
	// Loop detection: 0 = "certainly not a loop".
	unproductive_state_confidence: 0,
	confidence: 0,
};

export function valueForSchema(
	schema: JsonSchema | undefined,
	key = "",
): unknown {
	if (key in UTILITY_ANSWERS) return UTILITY_ANSWERS[key];
	if (!schema) return "ok";
	if (schema.enum && schema.enum.length > 0) return schema.enum[0];
	switch ((schema.type ?? "string").toLowerCase()) {
		case "object": {
			const out: Record<string, unknown> = {};
			for (const [k, v] of Object.entries(schema.properties ?? {})) {
				out[k] = valueForSchema(v, k);
			}
			return out;
		}
		case "array":
			return [];
		case "number":
		case "integer":
			return 0;
		case "boolean":
			return false;
		default:
			return "ok";
	}
}

type GeminiRequest = {
	tools?: { functionDeclarations?: unknown[] }[];
	contents?: { role?: string; parts?: Record<string, unknown>[] }[];
	generationConfig?: {
		responseMimeType?: string;
		responseSchema?: JsonSchema;
		responseJsonSchema?: JsonSchema;
	};
};

function usage(outTokens: number) {
	return {
		promptTokenCount: 1200,
		candidatesTokenCount: outTokens,
		totalTokenCount: 1200 + outTokens,
	};
}

function candidate(parts: unknown[], finishReason?: string) {
	return {
		candidates: [
			{
				content: { role: "model", parts },
				index: 0,
				...(finishReason ? { finishReason } : {}),
			},
		],
	};
}

export const QUOTA_ERROR_BODY = {
	error: {
		code: 429,
		message:
			"You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://ai.google.dev/gemini-api/docs/rate-limits.\n* Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 250",
		status: "RESOURCE_EXHAUSTED",
		details: [
			{
				"@type": "type.googleapis.com/google.rpc.QuotaFailure",
				violations: [
					{
						quotaMetric:
							"generativelanguage.googleapis.com/generate_content_free_tier_requests",
						quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier",
						quotaDimensions: { location: "global", model: "gemini-2.5-pro" },
						quotaValue: "250",
					},
				],
			},
			{
				"@type": "type.googleapis.com/google.rpc.Help",
				links: [
					{
						description: "Learn more about Gemini API quotas",
						url: "https://ai.google.dev/gemini-api/docs/rate-limits",
					},
				],
			},
		],
	},
};

function isUtility(body: Record<string, unknown>): boolean {
	const b = body as GeminiRequest;
	const hasTools = (b.tools ?? []).some(
		(t) => (t.functionDeclarations?.length ?? 0) > 0,
	);
	const cfg = b.generationConfig;
	const wantsJson =
		cfg?.responseMimeType === "application/json" ||
		cfg?.responseJsonSchema !== undefined ||
		cfg?.responseSchema !== undefined;
	return !hasTools || wantsJson;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
	res.writeHead(status, { "content-type": "application/json" });
	res.end(JSON.stringify(body));
}

async function respond(
	runner: ScenarioRunner,
	req: IncomingMessage,
	res: ServerResponse,
	url: string,
): Promise<void> {
	const body = parseJson(await readBody(req));
	const sse = /:streamGenerateContent/.test(url);
	const { n, step, index, aux } = runner.take(body, url);
	const shortUrl = url.split("?")[0];

	if (aux) {
		// Utility call: answer at once with the most boring valid value.
		const cfg = (body as GeminiRequest).generationConfig;
		const schema = cfg?.responseJsonSchema ?? cfg?.responseSchema;
		const wantsJson =
			cfg?.responseMimeType === "application/json" || schema !== undefined;
		const text = wantsJson
			? JSON.stringify(valueForSchema(schema ?? { type: "object" }))
			: (step.text ?? "ok");
		const base = { n, step: null, aux: true, url: shortUrl };
		runner.emit("request", base);
		const payload = {
			...candidate([{ text }], "STOP"),
			usageMetadata: usage(4),
		};
		if (sse) {
			res.writeHead(200, { "content-type": "text/event-stream" });
			res.end(`data: ${JSON.stringify(payload)}\n\n`);
		} else {
			sendJson(res, 200, payload);
		}
		runner.emit("response-end", { ...base, aborted: false });
		return;
	}

	const kind = stepKind(step);
	const tools = step.toolCalls?.map((c) => c.name);
	const base = {
		n,
		step: index,
		aux,
		url: shortUrl,
		kind,
		tag: step.tag,
		tools,
	};
	runner.emit("request", base);
	let aborted = false;
	res.on("close", () => {
		if (!res.writableFinished) aborted = true;
	});
	// Sleep in slices so a client abort (Esc) ends the wait promptly.
	const wait = async (ms: number) => {
		const until = Date.now() + ms;
		while (!aborted && Date.now() < until) {
			await sleep(Math.min(50, until - Date.now()));
		}
	};
	await wait(step.thinkMs ?? 0);
	if (aborted) {
		runner.emit("response-end", { ...base, aborted: true });
		return;
	}

	if (step.error || step.rateLimit) {
		const status = step.error?.status ?? 429;
		const payload = step.rateLimit
			? step.rateLimit.message
				? {
						error: {
							code: 429,
							message: step.rateLimit.message,
							status: "RESOURCE_EXHAUSTED",
						},
					}
				: QUOTA_ERROR_BODY
			: {
					error: {
						code: status,
						message: step.error?.message ?? "Internal error",
						status: step.error?.type ?? "INTERNAL",
					},
				};
		sendJson(res, status, payload);
		runner.emit("error", { ...base, status });
		return;
	}

	const frames: unknown[] = [];
	// Thought summaries: one "**Subject** body" part per paragraph.
	for (const t of (step.reasoning ?? "").split(/\n\n+/).filter(Boolean)) {
		frames.push(candidate([{ thought: true, text: t }]));
	}
	for (const c of wordChunks(step.text ?? "")) {
		frames.push(candidate([{ text: c }]));
	}
	const textFrames = frames.length;
	for (const call of step.toolCalls ?? []) {
		frames.push(
			candidate([{ functionCall: { name: call.name, args: call.args } }]),
		);
	}
	frames.push({
		...candidate([{ text: "" }], "STOP"),
		usageMetadata: usage(Math.ceil((step.text?.length ?? 0) / 4) + 8),
	});

	if (!sse) {
		const parts = frames.flatMap(
			(f) => (f as ReturnType<typeof candidate>).candidates[0].content.parts,
		);
		runner.emit("response-start", base);
		sendJson(res, 200, {
			...candidate(parts, "STOP"),
			usageMetadata: usage(8),
		});
		runner.emit("response-end", { ...base, aborted: false });
		return;
	}

	res.writeHead(200, {
		"content-type": "text/event-stream",
		"cache-control": "no-cache",
		connection: "keep-alive",
	});
	res.flushHeaders();
	runner.emit("response-start", base);
	const gap = textFrames > 0 ? (step.streamMs ?? 0) / textFrames : 0;
	for (let i = 0; i < frames.length && !aborted; i++) {
		res.write(`data: ${JSON.stringify(frames[i])}\n\n`);
		if (i < textFrames && gap > 0) await wait(gap);
	}
	if (!aborted) res.end();
	runner.emit("response-end", { ...base, aborted });
}

/** Start the scripted Gemini API on a free localhost port. */
export async function startGeminiMock(
	opts: MockServerOptions,
): Promise<MockServer> {
	const inner = opts.scenario;
	const runner = new ScenarioRunner({
		...opts,
		scenario: {
			...inner,
			isAux: (body, url) =>
				isUtility(body) || (inner.isAux?.(body, url) ?? false),
		},
	});
	const server = createServer((req, res) => {
		const url = req.url ?? "/";
		if (req.method === "POST" && /:countTokens/.test(url)) {
			void readBody(req).then(() => sendJson(res, 200, { totalTokens: 1200 }));
			return;
		}
		if (req.method === "POST" && /:(?:stream)?[gG]enerateContent/.test(url)) {
			respond(runner, req, res, url).catch(() => res.destroy());
			return;
		}
		void readBody(req).then(() => {
			runner.emit("error", { n: 0, step: null, aux: true, url, status: 404 });
			sendJson(res, 404, {
				error: { code: 404, message: `mock: no route ${req.method} ${url}` },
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
