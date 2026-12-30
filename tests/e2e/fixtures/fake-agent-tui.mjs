#!/usr/bin/env node
// E2E fixture: stands in for Claude Code or Codex by drawing recorded screens.
//
//   node fake-agent-tui.mjs <claude|codex> [--conversation=<id> --reply=<ask|done|error>] <screen>...
//
// Draws the first screen, moves to the next on each Enter, and leaves to the
// shell on the Enter after the last one, or on Ctrl-C. With a conversation id it
// also writes that CLI's transcript under $HOME: a turn starts with a "working"
// screen and ends with the next "idle" one. Each screen drawn is noted in
// $HOME/fake-draws/<terminal id>, so a test can wait for it.

import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const REPLIES = {
	error: "API Error",
	ask: "Which database should I use, Postgres or SQLite?",
	done: "Fixed the bug. All tests pass.",
};

const [provider, ...args] = process.argv.slice(2);
const options = Object.fromEntries(
	args.filter((a) => a.startsWith("--")).map((a) => a.slice(2).split("=")),
);
const names = args.filter((a) => !a.startsWith("--"));

const screensDir = new URL(
	`../../fixtures/attention/${provider}/screens/`,
	import.meta.url,
);
const index = JSON.parse(
	readFileSync(new URL("index.json", screensDir), "utf8"),
);
const screens = names.map((name) => {
	const screen = index.find((s) => s.name === name);
	if (!screen) throw new Error(`no ${provider} screen named ${name}`);
	const text = readFileSync(new URL(`${name}.txt`, screensDir), "utf8");
	return { ...screen, lines: text.replace(/\n$/, "").split("\n") };
});

const home = process.env.HOME;

function appendLine(file, value) {
	mkdirSync(dirname(file), { recursive: true });
	appendFileSync(file, `${value}\n`);
}

const note = (what) =>
	appendLine(
		join(home, "fake-draws", process.env.PHINGOO_TERMINAL_SESSION_ID),
		what,
	);

function claudeTranscript(id) {
	const file = join(home, ".claude", "projects", "e2e", `${id}.jsonl`);
	let last = null;
	const write = (type, message, extra) => {
		const uuid = randomUUID();
		appendLine(
			file,
			JSON.stringify({
				parentUuid: last,
				isSidechain: false,
				uuid,
				timestamp: new Date().toISOString(),
				sessionId: id,
				cwd: process.cwd(),
				type,
				message,
				...extra,
			}),
		);
		last = uuid;
	};
	return {
		start() {
			write(
				"user",
				{ role: "user", content: "Do the task." },
				{ promptId: randomUUID() },
			);
		},
		end(text) {
			write(
				"assistant",
				{
					id: `msg_${randomUUID()}`,
					type: "message",
					role: "assistant",
					content: [{ type: "text", text }],
					stop_reason: "end_turn",
				},
				options.reply === "error" ? { isApiErrorMessage: true } : undefined,
			);
		},
	};
}

function codexTranscript(id) {
	const file = join(
		home,
		".codex",
		"sessions",
		"2026",
		"01",
		"01",
		`rollout-2026-01-01T00-00-00-${id}.jsonl`,
	);
	let ordinal = 0;
	let turnId = null;
	const write = (type, payload) =>
		appendLine(
			file,
			JSON.stringify({
				timestamp: new Date().toISOString(),
				ordinal: ordinal++,
				type,
				payload,
			}),
		);
	const seconds = () => Math.floor(Date.now() / 1000);
	write("session_meta", { id, session_id: id, cwd: process.cwd() });
	return {
		start() {
			turnId = randomUUID();
			write("event_msg", {
				type: "task_started",
				turn_id: turnId,
				root_turn_id: turnId,
				started_at: seconds(),
			});
			write("event_msg", {
				type: "item_completed",
				turn_id: turnId,
				item: {
					type: "UserMessage",
					content: [{ type: "text", text: "Do the task." }],
				},
			});
		},
		end(text) {
			write("event_msg", {
				type: "task_complete",
				turn_id: turnId,
				root_turn_id: turnId,
				last_agent_message: text,
				completed_at: seconds(),
			});
		},
	};
}

const transcript = options.conversation
	? (provider === "claude" ? claudeTranscript : codexTranscript)(
			options.conversation,
		)
	: null;

let current = 0;
let turnOpen = false;

/** The screen as far as the terminal can hold it, its bottom rows kept. */
function view() {
	const screen = screens[current];
	const cols = process.stdout.columns;
	let end = screen.lines.length;
	while (end > 0 && screen.lines[end - 1].trim() === "") end--;
	const used = Math.max(end, screen.cursorRow + 1);
	const top = Math.max(0, used - process.stdout.rows);
	return {
		title: screen.title ?? provider,
		lines: screen.lines
			.slice(top, end)
			.map((line) => Array.from(line).slice(0, cols).join("")),
		cursorRow: Math.max(0, screen.cursorRow - top),
		cursorCol: Math.min(screen.cursorCol, cols - 1),
	};
}

function draw() {
	const { title, lines, cursorRow, cursorCol } = view();
	const body = lines.map((line, i) => `\x1b[${i + 1};1H${line}`).join("");
	process.stdout.write(
		`\x1b]0;${title}\x07\x1b[?7l\x1b[H\x1b[2J${body}` +
			`\x1b[${cursorRow + 1};${cursorCol + 1}H`,
	);
}

function show() {
	const { state } = screens[current].expect;
	// Written before the screen, so the turn has ended by the time it shows.
	if (transcript && state === "working" && !turnOpen) {
		turnOpen = true;
		transcript.start();
	} else if (transcript && state === "idle" && turnOpen) {
		turnOpen = false;
		transcript.end(REPLIES[options.reply]);
	}
	draw();
	note(screens[current].name);
}

// The last screen stays in place, as it does when the real CLI quits.
function leave() {
	const { lines } = view();
	process.stdout.write(
		`\x1b[?7h\x1b]0;\x07\x1b[${Math.max(1, lines.length)};1H\r\n`,
	);
	process.stdin.setRawMode(false);
	note("left");
	process.exit(0);
}

process.stdin.setRawMode(true);
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
	for (const key of chunk) {
		if (key === "\x03") leave();
		if (key !== "\r" && key !== "\n") continue;
		if (current === screens.length - 1) leave();
		current++;
		show();
	}
});
process.stdout.on("resize", draw);
show();
