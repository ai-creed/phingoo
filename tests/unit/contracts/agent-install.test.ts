import { describe, expect, it } from "vitest";
import { ProviderIdSchema } from "../../../shared/contracts/agent-install.js";

describe("ProviderIdSchema", () => {
	it("accepts the two supported agent providers", () => {
		expect(ProviderIdSchema.parse("claude-code")).toBe("claude-code");
		expect(ProviderIdSchema.parse("codex")).toBe("codex");
	});

	it("rejects a removed provider id", () => {
		expect(() => ProviderIdSchema.parse("ezio")).toThrow();
	});

	it("rejects an unknown provider id", () => {
		expect(() => ProviderIdSchema.parse("gemini")).toThrow();
	});
});
