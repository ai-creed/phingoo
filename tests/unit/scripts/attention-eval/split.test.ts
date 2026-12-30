import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
	createSplit,
	readSplit,
} from "../../../../scripts/attention-eval/lib/split";
import { makeHome } from "./make-home";

const keys = (provider: string, n: number) =>
	Array.from({ length: n }, (_, i) => `${provider}:${i}`);

describe("createSplit", () => {
	const create = (file: string, seed = 7) =>
		createSplit({
			file,
			seed,
			conversations: [...keys("claude", 10), ...keys("codex", 4)],
			evaluationShare: 0.5,
		});

	it("split membership is fixed before tuning", () => {
		const file = join(makeHome(), "nested", "split.json");

		const split = create(file);

		expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(split);
		expect(readSplit(file)).toEqual(split);
		expect(split.seed).toBe(7);
		expect(Date.parse(split.createdAt)).toBeGreaterThan(0);
		expect([...split.tuning, ...split.evaluation].sort()).toEqual(
			[...keys("claude", 10), ...keys("codex", 4)].sort(),
		);
		const before = readFileSync(file, "utf8");
		expect(() => create(file, 8)).toThrow(/already exists/);
		expect(readFileSync(file, "utf8")).toBe(before);
	});

	it("draws half of each provider, from the seed alone", () => {
		const home = makeHome();
		const split = create(join(home, "a.json"));
		const same = create(join(home, "b.json"));
		const other = create(join(home, "c.json"), 8);

		for (const side of [split.tuning, split.evaluation]) {
			expect(side.filter((k) => k.startsWith("claude:"))).toHaveLength(5);
			expect(side.filter((k) => k.startsWith("codex:"))).toHaveLength(2);
		}
		expect(same.evaluation).toEqual(split.evaluation);
		expect(other.evaluation).not.toEqual(split.evaluation);
	});

	it("draws keys that belong together as one", () => {
		const home = makeHome();
		const together = [
			["claude:0", "claude:1"],
			["claude:1", "claude:2"],
		];

		for (let seed = 0; seed < 20; seed++) {
			const split = createSplit({
				file: join(home, `${seed}.json`),
				seed,
				conversations: keys("claude", 8),
				evaluationShare: 0.5,
				together,
			});
			const side = split.evaluation.includes("claude:0")
				? split.evaluation
				: split.tuning;
			expect(side).toEqual(expect.arrayContaining(together.flat()));
			expect(split.tuning.length + split.evaluation.length).toBe(8);
			expect(split.evaluation.length).toBeGreaterThanOrEqual(4);
			expect(split.evaluation.length).toBeLessThanOrEqual(6);
		}
	});

	it("refuses to read a file that is missing or damaged", () => {
		const home = makeHome();
		expect(() => readSplit(join(home, "none.json"))).toThrow(/no split file/);
		for (const text of ['{"seed": 1,', "null", '{"seed": 1}']) {
			const file = join(home, "damaged.json");
			writeFileSync(file, text);
			expect(() => readSplit(file)).toThrow(/damaged split file/);
		}
	});
});
