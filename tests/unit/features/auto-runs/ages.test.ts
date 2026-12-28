import { describe, expect, it } from "vitest";
import {
	formatElapsed,
	formatStamp,
} from "../../../../src/features/auto-runs/logic/ages";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe("formatElapsed", () => {
	it.each([
		[-5 * SECOND, "1s"],
		[42 * SECOND, "42s"],
		[6 * MINUTE + 59 * SECOND, "6m"],
		[2 * HOUR + 40 * MINUTE, "2h 40m"],
		[3 * HOUR, "3h"],
		[DAY + 4 * HOUR + 30 * MINUTE, "1d 4h"],
		[2 * DAY + 30 * MINUTE, "2d"],
	])("%i ms reads %s", (ms, text) => {
		expect(formatElapsed(ms)).toBe(text);
	});
});

describe("formatStamp", () => {
	// Built from local time, so the expected text holds in every time zone.
	const local = (day: number, hour: number) =>
		new Date(2026, 11, day, hour, 5).toISOString();
	const now = Date.parse(local(9, 20));

	it("is the time of day for today", () => {
		expect(formatStamp(local(9, 0), now)).toBe("00:05");
	});

	it("has the date in front for another day", () => {
		expect(formatStamp(local(8, 23), now)).toBe("Dec 8 23:05");
	});
});
