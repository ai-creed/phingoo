import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { AttentionProvider } from "../../../../services/attention/types";
import { loadIndex, screensDir } from "./load-screen";

// The size limits are shared by every provider that has screens.
const PROVIDERS = (["claude", "codex"] as const).filter(
	(p: AttentionProvider) => existsSync(screensDir(p)),
);

const files = PROVIDERS.flatMap((p) =>
	readdirSync(screensDir(p)).map((name) => path.join(screensDir(p), name)),
);

describe("screen fixtures", () => {
	it("fixtures are sanitized and small", () => {
		for (const file of files) {
			expect(readFileSync(file, "utf8"), file).not.toMatch(
				/\/Users\/|\/home\/|scratchpad|[\w.+-]+@[\w-]+\.\w+/,
			);
		}
		expect(files.length).toBeLessThanOrEqual(70);
		const bytes = files.reduce((sum, file) => sum + statSync(file).size, 0);
		expect(bytes).toBeLessThan(400_000);
	});

	it.each(PROVIDERS)("every %s screen is indexed exactly once", (provider) => {
		const screens = readdirSync(screensDir(provider))
			.filter((name) => name.endsWith(".txt"))
			.map((name) => name.slice(0, -".txt".length));
		const indexed = loadIndex(provider).map((f) => f.name);
		expect([...indexed].sort()).toEqual(screens.sort());
	});
});
