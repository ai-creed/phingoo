import { describe, expect, it } from "vitest";
import type { Provider } from "../../../src/features/review/hooks/use-agent-install-status";
import { installCtaVisible } from "../../../src/features/review/logic/install-cta";

function provider(overrides: Partial<Provider>): Provider {
	return {
		id: "codex",
		displayName: "Codex",
		cliAvailable: true,
		configRootDetected: true,
		installed: false,
		cliPath: null,
		cliSource: "path",
		legacyInstalled: false,
		installIncomplete: false,
		lastInstallError: null,
		...overrides,
	};
}

describe("installCtaVisible", () => {
	it("is shown when every provider is plain missing", () => {
		expect(
			installCtaVisible([provider({}), provider({ id: "claude-code" })]),
		).toBe(true);
	});

	it("is hidden on an empty list", () => {
		expect(installCtaVisible([])).toBe(false);
	});

	it("is hidden when any provider is installed", () => {
		expect(
			installCtaVisible([provider({}), provider({ installed: true })]),
		).toBe(false);
	});

	it("is hidden when any provider is legacy", () => {
		expect(
			installCtaVisible([provider({}), provider({ legacyInstalled: true })]),
		).toBe(false);
	});

	it("is hidden when any provider is incomplete", () => {
		expect(
			installCtaVisible([provider({}), provider({ installIncomplete: true })]),
		).toBe(false);
	});
});
