#!/usr/bin/env node
// Appends Codex's own zero-token signals to the session's events.jsonl,
// unmodified, as `{ts, kind:"hook", name, data}`:
//   - lifecycle hooks (hooks.json): the payload arrives as JSON on stdin,
//     `name` = payload.hook_event_name;
//   - the legacy `notify` program: the payload is the last argv element,
//     `name` = "notify".
// The events file comes from PHINGOO_ATTENTION_EVENTS (set by the recorder).
// Prints nothing, so it never changes what Codex does.
import { appendFileSync, readFileSync } from "node:fs";

const file = process.env.PHINGOO_ATTENTION_EVENTS;
const mode = process.argv[2];
let raw = "";
if (mode === "notify") {
	raw = process.argv[process.argv.length - 1] ?? "";
} else {
	try {
		raw = readFileSync(0, "utf8");
	} catch {
		raw = "";
	}
}
let data;
try {
	data = JSON.parse(raw);
} catch {
	data = { unparsed: raw };
}
const name =
	mode === "notify"
		? "notify"
		: typeof data?.hook_event_name === "string"
			? data.hook_event_name
			: "hook";
if (file) {
	appendFileSync(
		file,
		`${JSON.stringify({ ts: Date.now(), kind: "hook", name, data })}\n`,
	);
}
