// Phingoo attention plugin for opencode.
//
// Appends one JSON line per run-state event of an opencode session to
// ~/.phingoo/attention/spool/opencode.jsonl, where the Phingoo app or
// `phingoo-notify watch` reads it to tell you when the session needs you.
//
// What it writes: the event type, the session id, the working directory and
// the few fields that say what state the session is in (status, which
// permission is being asked, an error name/message). It never writes prompts,
// model output, file contents or tool arguments, makes no network request,
// has no dependencies and never throws into opencode.
import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const ROTATE_BYTES = 4 * 1024 * 1024;

const EVENTS = new Set([
	"session.created",
	"session.status",
	"session.idle",
	"session.error",
	"session.deleted",
	"permission.asked",
	"permission.updated",
	"permission.replied",
	"question.asked",
	"question.replied",
	"question.rejected",
]);

function slim(type, p) {
	const out = {};
	if (!p || typeof p !== "object") return out;
	const sessionID = p.sessionID ?? p.info?.id;
	if (typeof sessionID === "string") out.sessionID = sessionID;
	if (
		type === "session.status" &&
		p.status &&
		typeof p.status.type === "string"
	) {
		out.status = { type: p.status.type };
	}
	if (type.startsWith("permission.")) {
		if (typeof p.permission === "string") out.permission = p.permission;
		if (typeof p.title === "string") out.title = p.title.slice(0, 200);
		if (typeof p.reply === "string") out.reply = p.reply;
	}
	if (type === "session.error" && p.error && typeof p.error === "object") {
		const message = p.error.data?.message;
		out.error = {
			name: typeof p.error.name === "string" ? p.error.name : "Error",
			...(typeof message === "string"
				? { data: { message: message.slice(0, 300) } }
				: {}),
		};
	}
	return out;
}

export const PhingooAttention = async ({ directory } = {}) => {
	const dir = join(
		process.env.PHINGOO_ATTENTION_DIR ||
			join(homedir(), ".phingoo", "attention"),
		"spool",
	);
	const file = join(dir, "opencode.jsonl");
	return {
		event: async ({ event }) => {
			try {
				if (!event || !EVENTS.has(event.type)) return;
				mkdirSync(dir, { recursive: true });
				try {
					if (statSync(file).size > ROTATE_BYTES) renameSync(file, `${file}.1`);
				} catch {
					// no spool file yet
				}
				const line = {
					ts: Date.now(),
					cli: "opencode",
					event: event.type,
					tsid: process.env.PHINGOO_TERMINAL_SESSION_ID || "",
					cwd: typeof directory === "string" ? directory : process.cwd(),
					payload: {
						type: event.type,
						properties: slim(event.type, event.properties),
					},
				};
				appendFileSync(file, `${JSON.stringify(line)}\n`);
			} catch {
				// Attention reporting must never break the agent.
			}
		},
	};
};

export default PhingooAttention;
