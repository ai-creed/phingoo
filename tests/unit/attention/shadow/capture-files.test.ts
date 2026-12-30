import { describe, expect, expectTypeOf, it } from "vitest";
import {
	captureNameOf,
	isCaptureStart,
	parseCaptureName,
} from "../../../../services/attention/shadow/capture-files";
import type { Shown } from "../../../../services/attention/shadow/capture-schema";
import type { WorktreeAttentionDisplay as Displayed } from "../../../../src/features/workspace/logic/sidebar-shell-summary";
import { EVERY_RECORD } from "./capture-records";

/** The last of the fields that a cut-off record has to have. */
const TELLING = {
	candidate: "terminalSessionId",
	report: "worktreeId",
	shown: "worktreeId",
	snapshot: "terminalSessionId",
	gap: "terminalSessionId",
	dropped: "count",
};

const cases = EVERY_RECORD.map((record) => [record.type, record] as const);

/** The object with one field, at any depth, missing or of another kind. */
function changesOf(value: object): object[] {
	return Object.entries(value).flatMap(([name, held]) => {
		const wrong = [undefined, typeof held === "number" ? String(held) : 5];
		// Only these fields and the lines of a screen may hold any text.
		if (!/^(?:worktreeId|conversationId|title|\d+)$/.test(name)) {
			wrong.push("a zebra", "z".repeat(65));
		}
		if (held !== null && typeof held === "object") {
			wrong.push(...(changesOf(held) as never[]));
		}
		return wrong.map((other) => {
			const changed: object = Array.isArray(value) ? [...value] : { ...value };
			return Object.assign(changed, { [name]: other });
		});
	});
}

describe("isCaptureStart", () => {
	it.each(cases)("knows a whole %s record", (_, record) => {
		const line = JSON.stringify(record);
		expect(isCaptureStart(`${line}\n`)).toBe(true);
		expect(isCaptureStart(line)).toBe(true);
	});

	it.each(cases)(
		"knows a %s record cut off anywhere behind its telling field",
		(type, record) => {
			const line = JSON.stringify(record);
			const field = JSON.stringify(record, [TELLING[type]]).slice(1, -1);
			const from = line.indexOf(field) + field.length;
			for (let end = 0; end < line.length; end++) {
				const start = line.slice(0, end);
				// Of a count any part is a count.
				const known = end >= (type === "dropped" ? from - 1 : from);
				expect(isCaptureStart(start), start).toBe(known);
				expect(isCaptureStart(`${start}\n`), start).toBe(false);
			}
		},
	);

	it.each(cases)("knows no %s record that is changed", (_, record) => {
		for (const changed of changesOf(record)) {
			const line = JSON.stringify(changed);
			expect(isCaptureStart(line), line).toBe(false);
			expect(isCaptureStart(`${line}\n`), line).toBe(false);
		}
		// Whole records, but not at the start of a line of their own.
		const line = JSON.stringify(record);
		for (const text of [`[${line}]`, `x${line}`, `${line}${line}\n`])
			expect(isCaptureStart(text), text).toBe(false);
	});

	it("knows no record of a type that is only a name in the language", () => {
		for (const type of ["toString", "constructor", "__proto__"])
			expect(isCaptureStart(`{"type":"${type}","ts":1}\n`), type).toBe(false);
	});

	it("knows no cut-off record with its fields in another order", () => {
		expect(isCaptureStart('{"ts":1,"type":"shown","worktreeId":"w",')).toBe(
			false,
		);
		expect(isCaptureStart('{"type":"shown","worktreeId":"w","ts":1,')).toBe(
			false,
		);
	});

	it("looks for the end of a path only as far as a path can go", () => {
		const start = '{"type":"shown","ts":1,"worktreeId":"';
		expect(isCaptureStart(`${start}${"w".repeat(4096)}",`)).toBe(true);
		expect(isCaptureStart(start + "w".repeat(8 << 20))).toBe(false);
	});

	it("names just the states and sources that the app can show", () => {
		expectTypeOf<Shown>().toEqualTypeOf<{
			state: Displayed["state"] | "none";
			source: Displayed["source"] | "none";
		}>();
	});
});

describe("the names of capture files", () => {
	const DATES = [
		...["2026-03-10", "0000-01-01", "9999-12-31", "2024-02-29"],
		...["2026-02-29", "2026-02-30", "2026-13-01", "2026-00-10", "2026-03-32"],
		...["+010000-01-01", "-000001-01-01", "2026-3-1", "", "2026-03-10T00"],
	];
	const NUMBERS = [
		...[1, 9, 10, 2 ** 31, 2 ** 53 - 2, 2 ** 53 - 1, 2 ** 53, 1e21, 1e200],
		...[0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY],
	];

	it.each(DATES)("one is given only if it can be read back: %j", (date) => {
		const isReal = DATES.indexOf(date) < 4;
		for (const n of NUMBERS) {
			const name = captureNameOf({ date, n });
			const isFine = isReal && Number.isSafeInteger(n) && n > 0;
			expect(name, String(n)).toBe(isFine ? `events-${date}.${n}.jsonl` : null);
			expect(name && parseCaptureName(name)).toEqual(
				isFine ? { date, n } : null,
			);
		}
	});

	it.each([
		...["007", "0", "00", "9007199254740992", "9007199254740993", "1e3", "-1"],
		...["1000000000000000000000", "", "1.0", " 1", "1 ", "١"],
	])("one with the number %j is not the store's", (n) => {
		expect(parseCaptureName(`events-2026-03-10.${n}.jsonl`)).toBeNull();
	});
});
