// Exit lines on real terminals. All that one CLI prints have the same text; only
// their colour, which the code under test never sees, tells whose they are.
import { afterEach, describe, expect, it } from "vitest";
import { virtualClock } from "../../../../scripts/attention-eval/lib/virtual-clock.js";
import { CandidateTracker } from "../../../../services/attention/candidate-tracker.js";
import { ExitLines } from "../../../../services/attention/screen/exit-lines.js";
import {
	frameFromMirror,
	linesOfMirror,
} from "../../../../services/attention/screen/frame.js";
import { readerFor } from "../../../../services/attention/screen/index.js";
import { AgentPresence } from "../../../../services/attention/screen/presence.js";
import type {
	AttentionProvider,
	AttentionVerdict,
} from "../../../../services/attention/types.js";
import { PtyMirror } from "../../../../services/pty-inspect/pty-mirror.js";
import { APPROVAL, PROVIDERS } from "../tracker-harness.js";

const ID = "0f9a1c2e-1234-4abc-8def-0123456789ab";
const EXIT = {
	claude: `claude --resume ${ID}`,
	codex: `To continue this session, run codex resume ${ID}`,
};
const RULE = "─".repeat(60);
/** A composer, with the cursor left in it. */
const COMPOSER = {
	claude: `${RULE}\r\n❯ \r\n${RULE}\r\n  ? for shortcuts\x1b[2A\x1b[3G`,
	codex: "› Ask Codex to do anything\r\n\r\n  gpt-5 · ~/work\x1b[2A\x1b[3G",
};
/** From the composer to the row below it. */
const LEAVE = "\x1b[2B\r\n";

const rowsOf = (n: number) =>
	Array.from({ length: n }, (_, i) => `file ${i}\r\n`).join("");

const open: { dispose(): void }[] = [];
afterEach(() => {
	for (const one of open.splice(0)) one.dispose();
});

function terminal(provider: AttentionProvider, cols = 100, rows = 24) {
	const clock = virtualClock(0);
	const mirror = new PtyMirror({ cols, rows });
	const presence = new AgentPresence(linesOfMirror(() => mirror));
	const verdicts: AttentionVerdict[] = [];
	const tracker = new CandidateTracker({
		reader: readerFor(provider),
		readFrame: () => {
			const frame = frameFromMirror(mirror);
			presence.see(frame);
			return frame;
		},
		departures: presence.departuresOf(provider),
		clock,
		startedAt: 0,
		readReply: () => new Promise(() => {}),
		onVerdict: (v) => verdicts.push(v),
	});
	open.push({
		dispose: () => {
			tracker.dispose();
			presence.drop();
			mirror.dispose();
		},
	});
	let printed = 0;
	return {
		mirror,
		tracker,
		verdicts,
		write: (data: string) => mirror.write(data),
		/** The line of the next agent to leave. */
		exitLine: () => `\x1b[38;5;${++printed}m${EXIT[provider]}\x1b[0m\r\n`,
		/** Whose line is the lowest on the screen: 1 is the first, 0 is none. */
		async lowest() {
			await mirror.drained();
			const { buffer } = mirror;
			for (let row = mirror.rows - 1; row >= 0; row--) {
				const line = buffer.getLine(buffer.baseY + row);
				const cell = line?.getCell(0);
				if (!line?.isWrapped && cell?.isFgPalette()) return cell.getFgColor();
			}
			return 0;
		},
		async look(ms = 1_000) {
			await mirror.drained();
			tracker.noteOutput();
			clock.advanceTo(clock.now() + ms);
			return tracker.current();
		},
	};
}

/** `count` agents that left, each started by the command under a prompt. */
function earlier(
	t: ReturnType<typeof terminal>,
	count: number,
	prompt: string,
): string {
	return Array.from(
		{ length: count },
		() => `${t.exitLine()}${prompt}$ resume it\r\n`,
	).join("");
}

describe("ExitLines on a terminal", () => {
	const PROMPTS = PROVIDERS.flatMap((provider) =>
		[1, 2, 3, 5].flatMap((height) =>
			["$ cat listing", "$ resume it"].flatMap((command) =>
				[0, 8, 16, 24, 40].map(
					(output) => [provider, height, command, output] as const,
				),
			),
		),
	);
	it.each(PROMPTS)(
		"%s has left under a prompt of %i lines and %s, however much is printed: %i rows and more",
		async (provider, height, command, least) => {
			const prompt = "~/work on main\r\n".repeat(height - 1);
			for (let output = least; output < least + 8; output++) {
				const t = terminal(provider);
				t.write(earlier(t, 1 + (output % 3), prompt) + COMPOSER[provider]);
				expect((await t.look()).state).toBe("idle");
				const own = t.exitLine();
				t.write(`${LEAVE}${own}${prompt}${command}\r\n${rowsOf(output)}`);
				const isSeen = (await t.lowest()) === 2 + (output % 3);
				// An exit line that no sample saw cannot tell anything.
				expect(isSeen).toBe(output + height < 23);
				await t.look();
				const dialog = APPROVAL[provider].lines.join("\r\n").trimEnd();
				t.write(`\r\n$ cat b\r\n${dialog}\r\n`);
				await t.look(5_000);
				const rules = t.verdicts.map((v) => v.rule);
				expect(rules.includes(`${provider}.exited`), `${output} rows`).toBe(
					isSeen,
				);
				if (isSeen) expect(t.verdicts, `${output} rows`).toHaveLength(2);
			}
		},
	);

	type Terminal = ReturnType<typeof terminal>;
	const CHANGES: Record<string, (t: Terminal) => void> = {
		"some output": (t) => t.write(rowsOf(6)),
		"a screenful": (t) => t.write(rowsOf(t.mirror.rows)),
		narrower: (t) => t.mirror.resize(33, t.mirror.rows),
		wider: (t) => t.mirror.resize(140, t.mirror.rows),
		lower: (t) => t.mirror.resize(t.mirror.cols, 14),
		higher: (t) => t.mirror.resize(t.mirror.cols, 50),
		"a cleared screen": (t) => t.write("\x1b[H\x1b[2J"),
		"a cleared scrollback": (t) => t.write("\x1b[3J"),
		"a full-screen program": (t) =>
			t.write(`\x1b[?1049h${EXIT.claude}\r\n${EXIT.codex}\x1b[?1049l`),
		"lines put in above": (t) =>
			t.write(
				`\x1b[1;4r\x1b[4;1H\r\nmore\r\nmore\x1b[r\x1b[${t.mirror.rows};1H\r\n`,
			),
	};
	const NAMES = Object.keys(CHANGES);
	it.each(
		PROVIDERS.flatMap((p) =>
			NAMES.flatMap((first) =>
				NAMES.map((second) => [p, first, second] as const),
			),
		),
	)(
		"%s has left when the lowest line is its own, and only then: %s, %s",
		async (provider, ...changes) => {
			for (const leaves of [null, 0, 1, 2]) {
				for (const often of [false, true]) {
					const t = terminal(provider);
					t.write(rowsOf(30) + earlier(t, 2, "~/work\r\n"));
					t.write(COMPOSER[provider]);
					expect((await t.look()).state).toBe("idle");
					t.write(LEAVE);
					let hasLeft = false;
					for (const [i, name] of [...changes, null].entries()) {
						if (i === leaves) {
							t.write(`${t.exitLine()}~/work\r\n$ resume it\r\n`);
						}
						if (name) {
							await t.mirror.drained();
							CHANGES[name](t);
						}
						if (!often && name) continue;
						hasLeft ||= (await t.lowest()) === 3;
						await t.look();
						const rules = t.verdicts.map((v) => v.rule);
						const at = `leaves ${leaves}, sampled ${often}`;
						expect(rules.includes(`${provider}.exited`), at).toBe(hasLeft);
					}
				}
			}
		},
	);

	it.each(
		PROVIDERS.flatMap((p) => [9_970, 9_990, 10_000, 10_040].map((n) => [p, n])),
	)("%s has left in a terminal of %i rows", async (p, before) => {
		const provider = p as AttentionProvider;
		for (const leaves of [false, true]) {
			const t = terminal(provider);
			t.write(rowsOf(before as number) + earlier(t, 1, ""));
			t.write(COMPOSER[provider]);
			expect((await t.look()).state).toBe("idle");
			t.write(LEAVE + (leaves ? t.exitLine() : "") + rowsOf(12));
			expect(await t.lowest()).toBe(leaves ? 2 : 1);
			await t.look();
			expect(t.verdicts).toHaveLength(leaves ? 2 : 1);
		}
	});

	it.each(PROVIDERS)(
		"%s has not left when a higher screen shows an exit line from before it",
		async (provider) => {
			for (const between of [0, 3, 30]) {
				for (const leaves of [false, true]) {
					const t = terminal(provider);
					t.write(earlier(t, 2, "") + rowsOf(20 + between));
					t.write(COMPOSER[provider]);
					expect((await t.look()).state).toBe("idle");
					expect(await t.lowest()).toBe(0);
					t.write(LEAVE + (leaves ? t.exitLine() : ""));
					await t.mirror.drained();
					t.mirror.resize(100, 80);
					expect(await t.lowest()).toBe(leaves ? 3 : 2);
					await t.look();
					expect(t.verdicts, `${between} rows`).toHaveLength(leaves ? 2 : 1);
				}
			}
		},
	);

	it.each(PROVIDERS)(
		"%s seen on the alternate screen speaks for the lines on the normal one",
		async (provider) => {
			for (const leaves of [false, true]) {
				const t = terminal(provider);
				t.write(earlier(t, 1, ""));
				await t.look();
				t.write(`\x1b[?1049h\x1b[H${COMPOSER[provider]}`);
				expect((await t.look()).state).toBe("idle");
				const before = t.verdicts.length;
				t.write(`\x1b[?1049l${leaves ? t.exitLine() : ""}$ `);
				await t.look();
				const rules = t.verdicts.slice(before).map((v) => v.rule);
				expect(rules).toEqual(leaves ? [`${provider}.exited`] : []);
			}
		},
	);

	it.each(PROVIDERS)(
		"nobody knows whose an exit line on the alternate screen is",
		async (provider) => {
			const t = terminal(provider);
			t.write(`\x1b[?1049h\x1b[H${COMPOSER[provider]}`);
			expect((await t.look()).state).toBe("idle");
			t.write(`\x1b[2J\x1b[H${t.exitLine()}$ `);
			await t.look();
			const dialog = APPROVAL[provider].lines.join("\r\n").trimEnd();
			t.write(`cat b\r\n${dialog}\r\n`);
			await t.look(5_000);
			expect(t.verdicts).toHaveLength(1);
			// An agent below it goes on.
			t.write(`\x1b[2J\x1b[H${t.exitLine()}${COMPOSER[provider]}`);
			expect((await t.look()).state).toBe("idle");
			expect(t.verdicts).toHaveLength(1);
		},
	);

	it("keeps no more marks than the screen has rows, and none at its end", async () => {
		const mirror = new PtyMirror({ cols: 100, rows: 10 });
		open.push(mirror);
		const held = new Set<object>();
		const exits = new ExitLines({
			...linesOfMirror(() => mirror),
			mark: (row) => {
				const mark = mirror.markRow(row);
				if (!mark) return null;
				const one = {
					row: () => mark.row(),
					drop: () => {
						held.delete(one);
						mark.drop();
					},
				};
				held.add(one);
				return one;
			},
		});
		let most = 0;
		for (let i = 0; i < 40; i++) {
			mirror.write(`${EXIT.claude}\r\n`.repeat(1 + (i % 4)));
			await mirror.drained();
			exits.look(Array.from({ length: Math.min(9, i + 1) }, (_, row) => row));
			if (i % 5 === 0) exits.vouch();
			most = Math.max(most, held.size);
		}
		// Its rows, those that were there with the agent, and the two above.
		expect(most).toBeLessThanOrEqual(22);
		exits.drop();
		expect(held.size).toBe(0);
	});
});
