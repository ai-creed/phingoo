import { describe, expect, expectTypeOf, it } from "vitest";
import { isCaptureStart } from "../../../../services/attention/shadow/capture-files";
import type { ShownRecord } from "../../../../services/attention/shadow/capture-schema";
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
		for (const [name, value] of Object.entries(record)) {
			const wrong = typeof value === "number" ? String(value) : 5;
			// A field that is `undefined` is not written.
			for (const other of [undefined, wrong]) {
				const line = JSON.stringify({ ...record, [name]: other });
				expect(isCaptureStart(line), line).toBe(false);
				expect(isCaptureStart(`${line}\n`), line).toBe(false);
			}
		}
		// Whole records, but not at the start of a line of their own.
		const line = JSON.stringify(record);
		for (const text of [`[${line}]`, `x${line}`, `${line}${line}\n`])
			expect(isCaptureStart(text), text).toBe(false);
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
		type Or<T> = T | "none";
		expectTypeOf<ShownRecord["state"]>().toEqualTypeOf<
			Or<Displayed["state"]>
		>();
		expectTypeOf<ShownRecord["source"]>().toEqualTypeOf<
			Or<Displayed["source"]>
		>();
	});
});
