// A stand-in "agent" for the phingoo-notify tests: it replays the exact pty
// bytes a real Claude Code 2.1.358 wrote up to its permission dialog (the
// .b64 fixture next to this file), then waits. Any key "answers" the dialog:
// it prints a line and exits with the code given as argv[3] (default 0).
import { readFileSync } from "node:fs";

const bytes = Buffer.from(readFileSync(process.argv[2], "utf8"), "base64");
process.stdout.write(bytes);
process.stdin.setRawMode?.(true);
process.stdin.resume();
process.stdin.once("data", () => {
	process.stdout.write("\r\nanswered\r\n");
	process.exit(Number(process.argv[3] ?? 0));
});
