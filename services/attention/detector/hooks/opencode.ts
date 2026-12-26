import type { AgentSignal } from "../types.js";

// opencode has no shell hooks; a plugin sees every bus event
// (`event: async ({ event }) => …`). The payload handled here is that raw
// event object, `{ id, type, properties }`, exactly as captured by
// scripts/attention-bench/drivers/opencode-plugin.mjs on opencode 1.18–1.19
// and Kilo CLI 7.x (same bus). Events used:
//   session.status   { sessionID, status: { type: "busy" | "idle" | "retry" } }
//   session.idle     { sessionID }
//   session.error    { sessionID, error: { name, data: { message } } }
//   permission.asked { sessionID, permission, patterns, metadata }
//   permission.replied { sessionID, requestID, reply: "once" | "always" | "reject" }
//   session.created  { sessionID, info }
type BusEvent = {
	type?: unknown;
	properties?: {
		sessionID?: unknown;
		status?: { type?: unknown };
		error?: { name?: unknown; data?: { message?: unknown } };
		permission?: unknown;
		patterns?: unknown;
		reply?: unknown;
	};
};

// opencode reports a failed turn as `session.error` immediately followed by
// `session.status idle` + `session.idle`. Those trailing idles must not turn
// "failed" back into "done", so the last error time is remembered per
// session and idles within this window are dropped.
const ERROR_IDLE_WINDOW_MS = 1500;
const lastErrorAt = new Map<string, number>();

/** Test hook: forget remembered errors. */
export function resetOpencodeHookMemory(): void {
	lastErrorAt.clear();
}

// Not failures: the user pressed esc, or opencode compacts and continues.
const BENIGN_ERRORS = new Set(["MessageAbortedError", "ContextOverflowError"]);

export function normalizeOpencodeHook(
	payload: unknown,
	at: number,
): AgentSignal | null {
	if (!payload || typeof payload !== "object") return null;
	const event = payload as BusEvent;
	if (typeof event.type !== "string") return null;
	const props = event.properties ?? {};
	const session = typeof props.sessionID === "string" ? props.sessionID : "";
	const signal = (
		kind: AgentSignal["kind"],
		detail: string | null = null,
	): AgentSignal => ({
		source: "hook",
		kind,
		at,
		detail,
	});
	const idle = (): AgentSignal | null => {
		const erroredAt = lastErrorAt.get(session);
		if (erroredAt !== undefined && at - erroredAt <= ERROR_IDLE_WINDOW_MS) {
			return null;
		}
		return signal("turn-end");
	};

	switch (event.type) {
		case "session.created":
			return signal("session-start");
		case "session.status": {
			const type = props.status?.type;
			if (type === "busy" || type === "retry") {
				lastErrorAt.delete(session);
				return signal("turn-start");
			}
			return type === "idle" ? idle() : null;
		}
		case "session.idle":
			return idle();
		case "session.error": {
			const name =
				typeof props.error?.name === "string" ? props.error.name : "";
			if (BENIGN_ERRORS.has(name)) return null;
			if (lastErrorAt.size > 500) lastErrorAt.clear();
			lastErrorAt.set(session, at);
			const message = props.error?.data?.message;
			return signal(
				"error",
				typeof message === "string" ? message : name || null,
			);
		}
		case "permission.asked": {
			const what =
				typeof props.permission === "string" ? props.permission : "permission";
			const patterns = Array.isArray(props.patterns)
				? props.patterns.filter((p): p is string => typeof p === "string")
				: [];
			return signal(
				"needs-input",
				patterns.length ? `${what}: ${patterns.join(", ")}` : what,
			);
		}
		case "permission.replied":
			// A rejection ends the turn (session.idle follows); an approval
			// puts the tool to work.
			return props.reply === "reject" ? null : signal("tool-start");
		default:
			return null;
	}
}
