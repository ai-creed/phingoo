#!/usr/bin/env node
// Claude Code hook command used ONLY by the attention benchmark recorder.
// Appends the raw hook payload to the session's events.jsonl (path in
// PHINGOO_BENCH_EVENTS) as { ts, kind: "hook", name, data }. It prints
// nothing and always exits 0, so it never changes what Claude Code does.
import { appendFileSync } from "node:fs";

const ts = Date.now();
const file = process.env.PHINGOO_BENCH_EVENTS;
const MAX = 2000;

// Tool inputs/outputs can be whole files; the labels only need the shape.
function clip(value, depth = 0) {
	if (typeof value === "string") {
		return value.length > MAX
			? `${value.slice(0, MAX)}…[${value.length - MAX} more chars]`
			: value;
	}
	if (depth > 8 || value === null || typeof value !== "object") return value;
	if (Array.isArray(value))
		return value.slice(0, 50).map((v) => clip(v, depth + 1));
	const out = {};
	for (const [k, v] of Object.entries(value)) out[k] = clip(v, depth + 1);
	return out;
}

let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
	raw += chunk;
});
process.stdin.on("end", () => {
	if (!file) return;
	let data;
	try {
		data = clip(JSON.parse(raw));
	} catch {
		data = { unparsed: raw.slice(0, MAX) };
	}
	const name =
		(data &&
			typeof data.hook_event_name === "string" &&
			data.hook_event_name) ||
		process.argv[2] ||
		"unknown";
	try {
		appendFileSync(
			file,
			`${JSON.stringify({ ts, kind: "hook", name, data })}\n`,
		);
	} catch {
		// Never fail the agent because the recorder's file went away.
	}
});
