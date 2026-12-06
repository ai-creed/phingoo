import { describe, expect, it, vi } from "vitest";
import { userDataOverride } from "../../../electron/main/e2e-user-data.js";

// Bug: docs/bugreports/bug-memory-insights-defaults-to-empty-run.md
describe("userDataOverride", () => {
	it("uses an explicit AI14ALL_USER_DATA_PATH", () => {
		const makeTemp = vi.fn(() => "/tmp/unused");
		expect(
			userDataOverride(
				{ AI14ALL_USER_DATA_PATH: "/x/data", AI14ALL_E2E: "1" },
				makeTemp,
			),
		).toBe("/x/data");
		expect(makeTemp).not.toHaveBeenCalled();
	});

	it("gives an e2e launch with no explicit path a fresh temp folder", () => {
		expect(userDataOverride({ AI14ALL_E2E: "1" }, () => "/tmp/e2e-1")).toBe(
			"/tmp/e2e-1",
		);
	});

	it("keeps the real userData for a normal launch", () => {
		const makeTemp = vi.fn(() => "/tmp/unused");
		expect(userDataOverride({}, makeTemp)).toBeNull();
		expect(makeTemp).not.toHaveBeenCalled();
	});
});
