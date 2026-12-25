#!/usr/bin/env node
// E2E fixture: a stand-in for Claude Code that draws the screens the
// attention detector reads, in the order a real turn produces them:
//
//   permission dialog  --Enter-->  spinner  --Enter-->  idle input prompt
//
// The screens are REAL: `claude-real-screens.json` holds the rendered
// viewport of a recorded Claude Code session (real CLI, real model; see its
// `source` block) at three instants, cut by
// `scripts/attention-bench/cut-e2e-screens.ts` — a Bash permission dialog,
// the spinner right after it was answered, and the idle prompt after the
// turn. Text only: colours are not reproduced, and this script — not Claude
// Code — decides when each screen appears.
//
// It sets the terminal title to "claude" (which is how the app detects the
// process as an agent), repaints the whole screen for each stage the way the
// real TUI does (cursor home + clear, no alt screen), and stays alive so the
// shell prompt never draws underneath. Ctrl-C or a third Enter exits.

import { readFileSync } from "node:fs";

const { screens } = JSON.parse(
	readFileSync(new URL("./claude-real-screens.json", import.meta.url), "utf8"),
);
const STAGES = [screens.permission, screens.working, screens.idle].map(
	(screen) => screen.lines,
);
let stage = 0;

function draw() {
	// The recording is 120 columns wide; a narrower terminal would wrap its
	// full-width rules, which the real TUI never does (it lays out to the
	// width it has), so clip instead.
	const width = process.stdout.columns || 120;
	const lines = STAGES[stage].map((line) => [...line].slice(0, width).join(""));
	process.stdout.write(`\x1b[H\x1b[2J${lines.join("\r\n")}`);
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
