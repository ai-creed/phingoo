import { describe, expect, it } from "vitest";
import { readEnv } from "../../../../shared/env/read-env";

describe("readEnv", () => {
	it("prefers PHINGOO_ over AI14ALL_", () => {
		expect(
			readEnv("DEBUG", { PHINGOO_DEBUG: "full", AI14ALL_DEBUG: "1" }),
		).toBe("full");
	});

	it("falls back to AI14ALL_ when PHINGOO_ is undefined", () => {
		expect(readEnv("GIT_PATH", { AI14ALL_GIT_PATH: "/g" })).toBe("/g");
	});

	it("keeps an empty PHINGOO_ value (set means set)", () => {
		expect(readEnv("DEBUG", { PHINGOO_DEBUG: "", AI14ALL_DEBUG: "1" })).toBe(
			"",
		);
	});

	it("returns undefined when neither is set", () => {
		expect(readEnv("DEBUG", {})).toBeUndefined();
	});
});
