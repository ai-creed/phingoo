#!/usr/bin/env node
// Generic hook sink for the attention benchmark. Wire it as an agent CLI's
// hook command: `node hook-logger.mjs <EventName>`. It reads the hook's JSON
// from stdin and appends it, UNMODIFIED, to $PHINGOO_EVENTS_FILE as
// `{ ts, kind: "hook", name: <EventName>, data: <payload> }`.
// It prints nothing and always exits 0, so it never changes what the CLI does.
import { appendFileSync } from "node:fs";

const ts = Date.now();
const name = process.argv[2] ?? "unknown";
const chunks = [];
const finish = () => {
	const text = Buffer.concat(chunks).toString("utf8");
	let data = null;
	try {
		data = text.trim() === "" ? null : JSON.parse(text);
	} catch {
		data = { raw: text };
	}
	const file = process.env.PHINGOO_EVENTS_FILE;
	if (file) {
		try {
			appendFileSync(
				file,
				`${JSON.stringify({ ts, kind: "hook", name, data })}\n`,
			);
		} catch {
			// the recorder went away; nothing to do
		}
	}
	process.exit(0);
};
if (process.stdin.isTTY) finish();
process.stdin.on("data", (c) => chunks.push(c));
process.stdin.on("end", finish);
process.stdin.on("error", finish);
setTimeout(finish, 2000).unref();
