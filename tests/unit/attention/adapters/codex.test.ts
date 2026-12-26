import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	codexAdapter,
	readCodexScreen,
} from "../../../../services/attention/detector/adapters/codex";
import { resolveAdapter } from "../../../../services/attention/detector/adapters/index";
import type { ScreenFrame } from "../../../../services/attention/detector/types";

// Every screen is real: cut from a corpus recording of the Codex CLI
// (`session` + `atSec` in index.json say which one). `truth` is the
// benchmark label at that instant, which comes from the scripted model
// server, Codex's hooks and the driver's keystrokes, never from the adapter.
const DIR = path.resolve(
	__dirname,
	"../../../fixtures/attention/codex/screens",
);

type Fixture = {
	name: string;
	cliVersion: string;
	session: string;
	atSec: number;
	cols: number;
	rows: number;
	title: string | null;
	truth: string;
	truthBasis: string | null;
	expect: { state: string; rule: string };
};

const FIXTURES = JSON.parse(
	readFileSync(path.join(DIR, "index.json"), "utf8"),
) as Fixture[];

function frame(f: Fixture, over: Partial<ScreenFrame> = {}): ScreenFrame {
	const lines = readFileSync(path.join(DIR, `${f.name}.txt`), "utf8")
		.replace(/\n$/, "")
		.split("\n");
	return {
		cols: f.cols,
		rows: f.rows,
		lines,
		cursorRow: 0,
		cursorCol: 0,
		altScreen: false,
		title: f.title,
		...over,
	};
}

function fixture(name: string): Fixture {
	const f = FIXTURES.find((x) => x.name === name);
	if (!f) throw new Error(`no fixture ${name}`);
	return f;
}

describe("codex adapter on real screens", () => {
	it.each(FIXTURES.map((f) => [f.name, f] as const))("%s", (_name, f) => {
		const got = readCodexScreen(frame(f));
		expect({ state: got.state, rule: got.rule }).toEqual(f.expect);
	});

	it("agrees with the benchmark label on every fixture that expects a state", () => {
		for (const f of FIXTURES) {
			if (f.expect.state === "unknown") continue;
			expect(`${f.name}:${f.expect.state}`).toBe(`${f.name}:${f.truth}`);
		}
	});

	it("reads the same state without a terminal title (screen-only rules)", () => {
		for (const f of FIXTURES) {
			if (f.expect.rule.startsWith("codex.title-")) continue;
			const got = readCodexScreen(frame(f, { title: null }));
			expect(`${f.name}:${got.state}`).toBe(`${f.name}:${f.expect.state}`);
		}
	});
});

describe("codex adapter rules", () => {
	it("quotes the question and the command of an approval dialog", () => {
		const got = readCodexScreen(frame(fixture("approval-command-0.150.0")));
		expect(got.state).toBe("waiting");
		expect(got.detail).toMatch(/Would you like to run the following command\?/);
		expect(got.detail).toMatch(/\$ \S/);
	});

	it("reports the error line of a failed turn", () => {
		const got = readCodexScreen(frame(fixture("error-0.150.0")));
		expect(got).toMatchObject({ state: "failed", rule: "codex.error-cell" });
		expect(got.detail).toBeTruthy();
		// Once a later turn has finished, the old error no longer counts.
		const later = readCodexScreen(
			frame(fixture("idle-after-error-scrolled-0.150.0")),
		);
		expect(later.state).toBe("done");
	});

	it("does not call a menu the user opened a question from the agent", () => {
		const got = readCodexScreen(
			frame(fixture("user-menu-permissions-0.150.0")),
		);
		expect(got).toMatchObject({ state: "unknown", rule: "codex.user-menu" });
	});

	it("ignores status-line and dialog look-alikes inside the transcript", () => {
		const got = readCodexScreen(frame(fixture("adversarial-idle-0.150.0")));
		expect(got.state).toBe("done");
	});

	it("reads a status line cut by a narrow terminal as working", () => {
		for (const name of [
			"working-status-cut-0.160.0",
			"working-status-ellipsis-0.172.0",
		]) {
			const got = readCodexScreen(frame(fixture(name), { title: null }));
			expect(got).toMatchObject({
				state: "working",
				rule: "codex.status-line-truncated",
			});
		}
	});

	it("needs the title spinner while 0.150 streams its answer (no status line)", () => {
		const f = fixture("working-streaming-title-only-0.150.0");
		expect(readCodexScreen(frame(f)).rule).toBe("codex.title-spinner");
		// Known limit: with no terminal title this screen is the idle composer.
		expect(readCodexScreen(frame(f, { title: null })).state).toBe("done");
	});

	// Real-model recordings (ChatGPT login), codex-cli 0.160.0 / 0.172.0.
	it("does not read the reconnect notice that covers an open approval as working", () => {
		// For a frame or two the dialog is replaced by the composer with
		// "Reconnecting to server…" above it and a spinning title.
		const got = readCodexScreen(
			frame(fixture("real-reconnecting-over-approval-0.160.0")),
		);
		expect(got).toMatchObject({ state: "unknown", rule: "codex.reconnecting" });
	});

	it("ignores a spinning title once the transcript ends on a closed turn", () => {
		const f = fixture("real-idle-title-spinner-0.160.0");
		expect(f.title).toMatch(/^[⠁-⣿] /);
		expect(readCodexScreen(frame(f))).toMatchObject({
			state: "done",
			rule: "codex.idle-composer",
		});
	});

	it("reads a submitted prompt with nothing after it as working", () => {
		// 0.160.0 draws its status line about a second after Enter.
		const got = readCodexScreen(
			frame(fixture("real-working-prompt-pending-0.160.0")),
		);
		expect(got).toMatchObject({
			state: "working",
			rule: "codex.prompt-pending",
		});
	});

	it("does not take the slash popup above the composer for a pending prompt", () => {
		const got = readCodexScreen(
			frame(fixture("real-slash-popup-above-composer-0.172.0")),
		);
		expect(got.state).toBe("done");
	});

	it("returns unknown for an empty screen", () => {
		const f = fixture("idle-composer-0.150.0");
		const blank = frame(f, { lines: Array.from({ length: f.rows }, () => "") });
		expect(readCodexScreen(blank).state).toBe("unknown");
	});
});

describe("codex adapter registration", () => {
	it("is picked for the codex binary and not for look-alikes", () => {
		expect(resolveAdapter("codex").id).toBe("codex");
		expect(resolveAdapter("/usr/local/bin/codex --model gpt-5.5").id).toBe(
			"codex",
		);
		expect(resolveAdapter("codex-helper").id).not.toBe("codex");
		// One frame (50 ms): 0.160.0 flashes "Working (0s …)" for ~10 ms when
		// it redraws an open approval after reconnecting to its server.
		expect(codexAdapter.settle.working).toBe(50);
		expect(codexAdapter.settle.done).toBeLessThan(900);
	});
});
