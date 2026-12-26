import { describe, expect, it } from "vitest";
import { formatElapsed } from "../../../../src/features/auto-runs/logic/ages";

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
