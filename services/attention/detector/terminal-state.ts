import type { AgentRunState, AgentSignal, AgentSignalKind } from "./types.js";

// Terminal state protocol, OSC 7501: an agent CLI reports its own run state
// to the terminal it draws in,
//
//   ESC ] 7501 ; state=<state>[:app=<name>][:kind=<kind>][:id=<id>][:msg=<base64>] (BEL | ESC \)
//
// It needs no hook, no plugin and no model tokens, and it is part of the pty
// stream itself, so every screen-reading mode sees it. Emitters found in the
// recorded corpus: Codex >= 0.172 (`app=codex`), Qwen Code (`app=qwen-code`),
// Crush (`app=crush`) and Copilot CLI (`app=copilot`). States seen:
// `working`, `blocked` (`kind=permission`, `kind=auth`; Qwen and Crush add
// `msg=<base64 of the question>`), `done`, `idle` (at the composer with no
// finished turn: start-up, or after an interrupt), `error`, and `clear`
// (a blocked item was closed). Fields are `:`-separated in any order.
// Some CLIs also send the query `OSC 7501 ; ?`; that is not a state.
//
// Pure: `payload` is the OSC body after `7501;`, which is what xterm's
// `parser.registerOscHandler(7501, …)` hands over.

export const TERMINAL_STATE_OSC = 7501;

/**
 * How long a reported state must stand before it is believed (ms), by the
 * run state it maps to. The CLIs report transient states around tool
 * dispatch and start-up; measured on the recorded corpus (scripted-model
 * tier, 97 sessions that carry the sequence):
 * - `done` for 68–374 ms between the end of the model stream and the tool
 *   call it asked for (Qwen Code, 20 of 21 cases; one of 796 ms);
 * - `working` for 1–79 ms while Codex starts or settles after a dialog,
 *   16–128 ms in Crush (15 cases), with the turn not running.
 * `blocked` and `error` were never seen as transients and are believed at
 * once. A state that is replaced within its hold time is never reported.
 */
export const TERMINAL_STATE_HOLD_MS: Record<
	Exclude<AgentRunState, "unknown">,
	number
> = {
	working: 150,
	waiting: 0,
	done: 400,
	failed: 0,
};

export type TerminalStateReport = {
	/** `working`, `blocked`, `done`, `idle`, `error`, `clear`, …, lower case. */
	state: string;
	app: string | null;
	kind: string | null;
	id: string | null;
	/** Decoded `msg`, one line, or null. */
	message: string | null;
};

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

function decodeMessage(value: string | undefined): string | null {
	if (!value || value.length > 4096 || !BASE64.test(value)) return null;
	try {
		const binary = atob(value);
		const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
		const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
		// Control characters never belong in a notification line.
		let clean = "";
		for (const ch of text) {
			const code = ch.codePointAt(0) ?? 0;
			clean += code < 0x20 || (code >= 0x7f && code <= 0x9f) ? " " : ch;
		}
		const line = clean.replace(/\s+/g, " ").trim();
		if (!line) return null;
		return line.length > 200 ? `${line.slice(0, 199)}…` : line;
	} catch {
		return null;
	}
}

/** Split an OSC 7501 body into its fields; null when it reports no state. */
export function parseTerminalStateReport(
	payload: string,
): TerminalStateReport | null {
	if (payload.length > 8192) return null;
	const fields = new Map<string, string>();
	for (const part of payload.split(":")) {
		const eq = part.indexOf("=");
		if (eq > 0 && !fields.has(part.slice(0, eq))) {
			fields.set(part.slice(0, eq), part.slice(eq + 1));
		}
	}
	const state = fields.get("state")?.toLowerCase();
	if (!state || !/^[a-z-]{1,32}$/.test(state)) return null;
	const short = (v: string | undefined) =>
		v && /^[\w.@/ -]{1,80}$/.test(v) ? v : null;
	return {
		state,
		app: short(fields.get("app")),
		kind: short(fields.get("kind")),
		id: short(fields.get("id")),
		message: decodeMessage(fields.get("msg")),
	};
}

function signal(
	kind: AgentSignalKind,
	at: number,
	detail: string | null,
): AgentSignal {
	return { source: "terminal", kind, at, detail };
}

/**
 * One OSC 7501 body -> AgentSignal, with no memory of earlier reports.
 * `working` -> turn-start, `blocked` -> needs-input (detail: the CLI's own
 * message, else the kind), `done` / `idle` -> turn-end, `error` -> error.
 * Anything else (`clear`, the `?` query, unknown states) -> null.
 */
export function parseTerminalState(
	payload: string,
	at: number,
): AgentSignal | null {
	const report = parseTerminalStateReport(payload);
	return report ? reportSignal(report, at) : null;
}

function reportSignal(
	report: TerminalStateReport,
	at: number,
): AgentSignal | null {
	switch (report.state) {
		case "working":
			return signal("turn-start", at, null);
		case "blocked":
			return signal(
				"needs-input",
				at,
				report.message ?? report.kind ?? report.id,
			);
		case "done":
			return signal("turn-end", at, null);
		case "idle":
			return signal("turn-end", at, "idle");
		case "error":
			return signal("error", at, report.message);
		default:
			return null;
	}
}

/**
 * The reports of ONE terminal session, read in order. Adds the rules that
 * need the previous report:
 * - `idle` after `error` says nothing new: the CLI is back at its composer,
 *   but the turn still ended in a failure nobody has answered. The failure
 *   stands until the next turn starts (seen in Codex 0.172: `error`, then
 *   `idle` 0.7 s before the next prompt was submitted).
 * - the first report being `idle` is the CLI announcing itself, not the end
 *   of anything, so it is marked `tentative`: it is the earliest sign of an
 *   agent sitting at its first prompt, but it must not displace what has
 *   already been seen. Codex 0.172 reports it while a prompt typed during
 *   start-up is still queued ("Waiting for startup" on screen, read as
 *   working), 0.6–0.8 s before its own `working`.
 * - `clear` after `blocked` closes the question (Qwen Code's sign-in dialog,
 *   Codex's start-up dialogs): nothing is being asked any more, and no turn
 *   is running, so it reads as the end of that turn. A `clear` at any other
 *   time carries no state.
 */
export class TerminalStateReader {
	private last: string | null = null;

	push(payload: string, at: number): AgentSignal | null {
		const report = parseTerminalStateReport(payload);
		if (!report) return null;
		const previous = this.last;
		this.last = report.state;
		if (report.state === "idle" && previous === "error") return null;
		if (report.state === "idle" && previous === null) {
			return { ...signal("turn-end", at, "idle"), tentative: true };
		}
		if (report.state === "clear") {
			return previous === "blocked" ? signal("turn-end", at, "idle") : null;
		}
		return reportSignal(report, at);
	}

	/** Forget the sequence (the agent left; a new one may start). */
	reset(): void {
		this.last = null;
	}
}
