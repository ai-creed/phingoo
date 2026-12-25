// Shared scenario-script API of the scripted model servers (`openai-chat.ts`,
// `anthropic.ts`). A scenario is an ordered list of steps; every "main"
// request from the CLI consumes the next step. Requests a CLI makes on the
// side (title generation, summaries, model listing) are "aux": they get a
// short fixed reply and never consume a step.
//
// Everything a server does is appended to the session's events.jsonl as
// `{ ts, kind: "model", name, data }` so labels can be derived from it.
import { appendFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";

export type MockToolCall = {
	name: string;
	args: Record<string, unknown>;
};

export type MockStep = {
	/** Silence before the first byte of the response (model "thinking"). */
	thinkMs?: number;
	/** Reasoning text streamed before the answer, when the API has a slot. */
	reasoning?: string;
	/** Assistant text, streamed word by word. */
	text?: string;
	/** Total time over which `text` is streamed. */
	streamMs?: number;
	/** Tool calls that end this response (finish reason "tool_calls"). */
	toolCalls?: MockToolCall[];
	/** Reply with an HTTP error instead (after `thinkMs`). */
	error?: { status: number; message: string; type?: string };
	/** Reply 429 with a Retry-After header. */
	rateLimit?: { retryAfterSec: number; message?: string };
	/** Free-form tag copied into the events (e.g. "gated-tool"). */
	tag?: string;
};

export type MockScenario = {
	steps: MockStep[];
	/** Reply once the steps are used up. Default: a short final text. */
	fallback?: MockStep;
	/**
	 * True for a side request that must not consume a step. Receives the
	 * parsed JSON body. Default: never.
	 */
	isAux?(body: Record<string, unknown>, url: string): boolean;
	/** Text returned to aux requests. */
	auxText?: string;
};

export type MockModelEvent = {
	ts: number;
	name: "request" | "response-start" | "response-end" | "error";
	data: {
		n: number; // request counter, 1-based, aux included
		step: number | null; // index into scenario.steps; null = aux/fallback
		aux: boolean;
		url: string;
		kind?: "text" | "tool-calls" | "error" | "rate-limit";
		tools?: string[];
		/** Names of the tools the CLI offered in this request (audit). */
		offered?: string[];
		tag?: string;
		status?: number;
		aborted?: boolean;
	};
};

export type MockServer = {
	readonly port: number;
	/** `http://127.0.0.1:<port>` (no path). */
	readonly origin: string;
	readonly events: readonly MockModelEvent[];
	/** Called synchronously for every event, after it is written. */
	onEvent(listener: (event: MockModelEvent) => void): void;
	/** Resolve with the first FUTURE-or-past event matching `match`. */
	waitFor(
		match: (event: MockModelEvent) => boolean,
		timeoutMs: number,
	): Promise<MockModelEvent>;
	close(): Promise<void>;
};

export type MockServerOptions = {
	scenario: MockScenario;
	/** events.jsonl of the session being recorded; omit to keep in memory. */
	eventsFile?: string;
	port?: number;
};

export const sleep = (ms: number) =>
	new Promise<void>((resolve) => setTimeout(resolve, ms));

export function readBody(req: IncomingMessage): Promise<string> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		req.on("data", (c: Buffer) => chunks.push(c));
		req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
		req.on("error", reject);
	});
}

export function parseJson(text: string): Record<string, unknown> {
	try {
		const v: unknown = JSON.parse(text);
		return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
	} catch {
		return {};
	}
}

/** Tool names from a Chat Completions or Messages request body. */
export function offeredTools(body: Record<string, unknown>): string[] {
	if (!Array.isArray(body.tools)) return [];
	return body.tools
		.map((t: unknown) => {
			const tool = t as { name?: unknown; function?: { name?: unknown } };
			return tool.function?.name ?? tool.name;
		})
		.filter((n): n is string => typeof n === "string");
}

/** Words with their trailing whitespace, so joined chunks equal the text. */
export function wordChunks(text: string): string[] {
	return text.match(/\S+\s*|\s+/g) ?? [];
}

export function stepKind(
	step: MockStep,
): NonNullable<MockModelEvent["data"]["kind"]> {
	if (step.error) return "error";
	if (step.rateLimit) return "rate-limit";
	if (step.toolCalls?.length) return "tool-calls";
	return "text";
}

/** Step bookkeeping + event log shared by both servers. */
export class ScenarioRunner {
	readonly events: MockModelEvent[] = [];
	private listeners: Array<(event: MockModelEvent) => void> = [];
	private next = 0;
	private requests = 0;

	constructor(private readonly opts: MockServerOptions) {}

	take(
		body: Record<string, unknown>,
		url: string,
	): { n: number; step: MockStep; index: number | null; aux: boolean } {
		const n = ++this.requests;
		const scenario = this.opts.scenario;
		if (scenario.isAux?.(body, url)) {
			return {
				n,
				step: { text: scenario.auxText ?? "Scripted session" },
				index: null,
				aux: true,
			};
		}
		if (this.next < scenario.steps.length) {
			const index = this.next++;
			return { n, step: scenario.steps[index], index, aux: false };
		}
		return {
			n,
			step: scenario.fallback ?? { text: "Done." },
			index: null,
			aux: false,
		};
	}

	emit(name: MockModelEvent["name"], data: MockModelEvent["data"]): void {
		const event: MockModelEvent = { ts: Date.now(), name, data };
		this.events.push(event);
		if (this.opts.eventsFile) {
			appendFileSync(
				this.opts.eventsFile,
				`${JSON.stringify({ ts: event.ts, kind: "model", name, data })}\n`,
			);
		}
		for (const l of [...this.listeners]) l(event);
	}

	onEvent(listener: (event: MockModelEvent) => void): void {
		this.listeners.push(listener);
	}

	waitFor(
		match: (event: MockModelEvent) => boolean,
		timeoutMs: number,
	): Promise<MockModelEvent> {
		const seen = this.events.find(match);
		if (seen) return Promise.resolve(seen);
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.listeners = this.listeners.filter((l) => l !== listener);
				reject(new Error("mock-llm waitFor timed out"));
			}, timeoutMs);
			const listener = (event: MockModelEvent) => {
				if (!match(event)) return;
				clearTimeout(timer);
				this.listeners = this.listeners.filter((l) => l !== listener);
				resolve(event);
			};
			this.listeners.push(listener);
		});
	}
}
