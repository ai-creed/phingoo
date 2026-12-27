import { describe, expect, it } from "vitest";
import { runJump, watchJumps } from "../../../src/lib/last-jump";

/** A press whose target still loads, until it is told how the jump ends. */
const press = () => {
	let settle!: (arrives: boolean) => void;
	const done = runJump(async (arrive) => {
		if (await new Promise<boolean>((resolve) => (settle = resolve))) {
			arrive({ end: () => {} });
		}
	});
	const end = (arrives: boolean) => {
		settle(arrives);
		return done;
	};
	return { arrives: () => end(true), fails: () => end(false) };
};

describe("watchJumps", () => {
	it("tells of a jump that has arrived since, also one pressed before", async () => {
		const jump = press();
		const hasJumped = watchJumps();
		expect(hasJumped()).toBe(false);

		await jump.arrives();

		expect(hasJumped()).toBe(true);
	});

	it("tells of a jump pressed since, for as long as it may arrive", async () => {
		const hasJumped = watchJumps();
		const jump = press();
		expect(hasJumped()).toBe(true);

		await jump.fails();

		expect(hasJumped()).toBe(false);
	});

	it("does not tell of one that has arrived before", async () => {
		await press().arrives();

		expect(watchJumps()()).toBe(false);
	});

	it.each([
		["fails", false],
		["arrives", true],
	])("tells of a jump also if an older one then %s", async (_, arrives) => {
		const older = press();
		const hasJumped = watchJumps();
		await press().arrives();

		await (arrives ? older.arrives() : older.fails());

		expect(hasJumped()).toBe(true);
	});

	it("tells of an older jump that arrives after a newer one", async () => {
		const older = press();
		await press().arrives();
		const hasJumped = watchJumps();

		await older.arrives();

		expect(hasJumped()).toBe(true);
	});
});
