#!/usr/bin/env node
// E2E fixture: a stand-in for Claude Code that draws the screens the
// attention detector reads, in the order a real turn produces them:
//
//   permission dialog  --Enter-->  spinner  --Enter-->  idle input prompt
//
// It sets the terminal title to "claude" (which is how the app detects the
// process as an agent), repaints the whole screen for each stage the way the
// real TUI does (cursor home + clear, no alt screen), and stays alive so the
// shell prompt never draws underneath. Ctrl-C or a fourth Enter exits.
//
// The screens are transcribed from Claude Code 2.x's layout; they deliberately
// contain no y/n, "error:" or "done" wording, so the legacy regex classifier
// cannot produce the states the spec asserts.

const RULE = "─".repeat(60);

const PERMISSION = [
	"⏺ Bash(rm -rf build)",
	"  ⎿  Running…",
	"",
	RULE,
	" Bash command",
	"",
	"   rm -rf build",
	"   Remove the build directory",
	"",
	" Do you want to proceed?",
	" ❯ 1. Yes",
	"   2. Yes, and don't ask again for rm commands in this folder",
	"   3. No, and tell Claude what to do differently (esc)",
];

const SPINNER = [
	"⏺ Bash(rm -rf build)",
	"  ⎿  Running…",
	"",
	"✻ Cooking… (3s · ↓ 120 tokens · esc to interrupt)",
	"",
	RULE,
	"❯ ",
	RULE,
	"  ? for shortcuts",
];

const IDLE = [
	"⏺ Bash(rm -rf build)",
	"  ⎿  (No content)",
	"",
	"⏺ Removed the build directory.",
	"",
	RULE,
	"❯ ",
	RULE,
	"  ? for shortcuts",
];

const STAGES = [PERMISSION, SPINNER, IDLE];
let stage = 0;

function draw() {
	process.stdout.write(`\x1b[H\x1b[2J${STAGES[stage].join("\r\n")}\r\n`);
}

process.stdout.write("\x1b]0;claude\x07");
draw();

if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.resume();
process.stdin.on("data", (chunk) => {
	for (const byte of chunk) {
		if (byte === 0x03) process.exit(0); // Ctrl-C
		if (byte === 0x0d || byte === 0x0a) {
			stage++;
			if (stage >= STAGES.length) process.exit(0);
			draw();
		}
	}
});
