import { readFileSync } from "node:fs";
import path from "node:path";
import type { ScreenFrame } from "../../../../services/attention/detector/types";

// Screen fixtures under tests/fixtures/attention/<cli>/<name>.json are real
// viewports cut from corpus recordings (`source` says which session and
// second). They are never hand-written.
type FrameFixture = ScreenFrame & { source: string; cliVersion: string };

const ROOT = path.resolve(__dirname, "../../../fixtures/attention");

export function loadFrame(cli: string, name: string): ScreenFrame {
	const f = JSON.parse(
		readFileSync(path.join(ROOT, cli, `${name}.json`), "utf8"),
	) as FrameFixture;
	return {
		cols: f.cols,
		rows: f.rows,
		lines: f.lines,
		cursorRow: f.cursorRow,
		cursorCol: f.cursorCol,
		altScreen: f.altScreen,
		title: f.title,
	};
}
