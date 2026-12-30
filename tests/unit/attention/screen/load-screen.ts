import { readFileSync } from "node:fs";
import path from "node:path";
import type {
	AttentionProvider,
	ScreenFrame,
	ScreenReading,
} from "../../../../services/attention/types";

export const FIXTURES_ROOT = path.resolve(
	__dirname,
	"../../../fixtures/attention",
);

/** One screen cut from a recording of the real CLI; `truth` is its label. */
export type ScreenFixture = {
	name: string;
	cliVersion: string;
	session: string;
	atSec: number;
	cols: number;
	rows: number;
	cursorRow: number;
	cursorCol: number;
	title: string | null;
	truth: string;
	expect: ScreenReading;
};

export function screensDir(provider: AttentionProvider): string {
	return path.join(FIXTURES_ROOT, provider, "screens");
}

export function loadIndex(provider: AttentionProvider): ScreenFixture[] {
	return JSON.parse(
		readFileSync(path.join(screensDir(provider), "index.json"), "utf8"),
	) as ScreenFixture[];
}

export function loadScreen(
	provider: AttentionProvider,
	fixture: ScreenFixture,
): ScreenFrame {
	const file = path.join(screensDir(provider), `${fixture.name}.txt`);
	return {
		cols: fixture.cols,
		rows: fixture.rows,
		lines: readFileSync(file, "utf8").replace(/\n$/, "").split("\n"),
		cursorRow: fixture.cursorRow,
		cursorCol: fixture.cursorCol,
		altScreen: false,
		title: fixture.title,
	};
}
