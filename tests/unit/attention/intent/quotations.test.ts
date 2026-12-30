// Whose words a request is, after every order of quotation marks, against a search
// through all ways to pair them off.
import { beforeAll, describe, expect, it } from "vitest";
import { classifyReply } from "../../../../services/attention/intent/classify-reply";

const KINDS = [
	["straight", '"', '"'],
	["curly", "“", "”"],
	["single", "'", "'"],
	["curly single", "‘", "’"],
] as const;
export type Kind = (typeof KINDS)[number];

type Mark = {
	text: string;
	opens?: number;
	closes?: number;
	/** What it costs to end a quotation of several sentences here. */
	breaksOff?: number;
	stray: number;
};

/** The words around each mark, and what it costs to take the mark for what. */
export function marksOf([name, open, close]: Kind): Record<string, Mark> {
	const isStraight = open === close;
	const breaksOff = isStraight ? 1 : 0;
	const marks: Record<string, Mark> = {
		opening: { text: `The ${open}old one`, opens: 0, stray: 1 },
		closing: {
			text: `It is set.${close} Then`,
			closes: 0,
			// Without its direction it could open one, though no word touches it.
			opens: isStraight ? 1 : undefined,
			stray: 1,
		},
		"closing in a sentence": {
			text: `The key${close} now`,
			closes: 0,
			breaksOff,
			stray: 1,
		},
		"lone opening": {
			text: `A ${open} was`,
			opens: 1,
			closes: isStraight ? 1 : undefined,
			breaksOff,
			stray: 1,
		},
		"lone closing": {
			text: `The ${close} is`,
			opens: isStraight ? 1 : undefined,
			closes: 1,
			breaksOff,
			stray: 1,
		},
		inch: { text: `The 5${close} pipe`, closes: 0, breaksOff: 1, stray: 0 },
	};
	if (name.includes("single")) {
		marks.possessive = {
			text: `The users${close} data`,
			closes: 0,
			breaksOff: 1,
			stray: 0,
		};
		marks["left-out letter"] = { text: `The ${open}90s`, opens: 0, stray: 0 };
	}
	return marks;
}

/** Every pairing's cost, and between which marks it has a quotation. */
function* pairings(
	marks: readonly Mark[],
	crossing: (end: Mark) => number,
	from = 0,
): Generator<{ cost: number; held: readonly number[] }> {
	if (from >= marks.length) {
		yield { cost: 0, held: [] };
		return;
	}
	const first = marks[from]!;
	for (const rest of pairings(marks, crossing, from + 1)) {
		yield { cost: rest.cost + first.stray, held: rest.held };
	}
	for (let to = from + 1; to < marks.length; to++) {
		const last = marks[to]!;
		if (first.opens === undefined || last.closes === undefined) continue;
		const inside = marks.slice(from + 1, to);
		const cost =
			first.opens +
			last.closes +
			crossing(last) +
			inside.reduce((sum, mark) => sum + mark.stray, 0);
		const held = Array.from({ length: to - from }, (_, i) => from + i + 1);
		for (const rest of pairings(marks, crossing, to + 1)) {
			yield { cost: rest.cost + cost, held: [...held, ...rest.held] };
		}
	}
}

const REQUEST = "I need your approval before I can go on.";

/** The first gap whose request is not taken as the pairings say, if any. */
export function misread(marks: readonly Mark[]): string | null {
	for (const [between, crossing] of [
		[" ", (end: Mark) => end.breaksOff ?? 0],
		["\n\n", () => 1],
	] as const) {
		const all = [...pairings(marks, crossing)];
		const most = Math.min(...all.map(({ cost }) => cost)) + 1;
		const allowed = all.filter(({ cost }) => cost <= most);
		for (let gap = 0; gap <= marks.length; gap++) {
			const holding = allowed.filter(({ held }) => held.includes(gap)).length;
			const expected =
				holding === 0
					? "waiting"
					: holding === allowed.length
						? "ready"
						: "unknown";
			const parts = ["Done.", ...marks.map((mark) => mark.text)].map(
				(part, i) => `${part} it runs.${i === gap ? ` ${REQUEST}` : ""}`,
			);
			const reply = parts.join(between);
			const { intent } = classifyReply(reply);
			if (intent !== expected) return `${intent}, not ${expected}: ${reply}`;
		}
	}
	return null;
}

describe("whose a request between quotation marks is", () => {
	// The first replies take long: all patterns are compiled as they are first used.
	beforeAll(() => {
		for (const mark of ['"', "“", "'", "‘"]) {
			classifyReply(`Done. The ${mark}key is set. ${REQUEST}\n\n- It runs.`);
		}
	}, 60_000);

	it.each(
		KINDS.flatMap((kind) => {
			const names = Object.keys(marksOf(kind));
			return names.flatMap((first) =>
				names.map((second) => [kind[0], first, second, kind] as const),
			);
		}),
	)("in %s marks: %s, %s, then any", (_kind, first, second, kind) => {
		const marks = marksOf(kind);
		const two = [marks[first]!, marks[second]!];
		expect(misread(two.slice(0, 1))).toBeNull();
		expect(misread(two)).toBeNull();
		for (const third of Object.values(marks)) {
			expect(misread([...two, third])).toBeNull();
		}
	});

	it.each(KINDS.filter(([name]) => name.includes("single")))(
		"a quotation between two apostrophes in %s marks",
		(...kind) => {
			const marks = marksOf(kind);
			const names = ["left-out letter", "opening", "closing", "possessive"];
			expect(misread(names.map((name) => marks[name]!))).toBeNull();
		},
	);

	it.each(
		KINDS.flatMap((kind) =>
			[4, 5, 6].flatMap((length) =>
				Array.from(
					{ length: 8 },
					(_, seed) => [length, kind[0], seed, kind] as const,
				),
			),
		),
	)("%i marks in %s marks, seed %i", (length, _kind, seed, kind) => {
		const marks = Object.values(marksOf(kind));
		let state = seed * 7919 + length;
		for (let i = 0; i < 6; i++) {
			const some = Array.from({ length }, () => {
				state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff;
				return marks[(state >>> 16) % marks.length]!;
			});
			expect(misread(some)).toBeNull();
		}
	});

	it.each([
		['Done. I updated the 15" laptop. The old prompt read "… ', '"', "ready"],
		["Done. The old prompt read 'The users' data is safe. ", "'", "unknown"],
		['Done. The "old pipe. It read "Is it set? ', '"', "ready"],
		['Done. The 15" and the 13" one read "It is set. ', '"', "ready"],
	])(
		"a mark that is no part of it does not undo a quotation: %s",
		(before, after, intent) => {
			for (const gap of ["", "\n"]) {
				const request = "Which database should the migration target?";
				const quoted = `${before}The schema is ready.${gap || " "}${request}${after}`;
				expect(classifyReply(quoted).intent, quoted).toBe(intent);
				const asked = `${quoted}\n\n${request}`;
				expect(classifyReply(asked).intent, asked).toBe("waiting");
			}
		},
	);

	it.each([
		...['"', '"a ', 'a" ', '5" ', "'90s ", "s' ", "‘a ", "“", "“a. ", "”\n\n"],
		...['" ', "'a. ", "“a ‘b' \"", '"\n- a', "'\n", "…", '"**'],
	])(
		"a long text of %j takes no longer than its length",
		(unit) => {
			const text = `Done. ${unit.repeat(30_000 / unit.length)}`;
			const before = process.cpuUsage();
			classifyReply(text);
			const { user, system } = process.cpuUsage(before);
			expect((user + system) / 1000).toBeLessThan(900);
		},
		60_000,
	);
});
