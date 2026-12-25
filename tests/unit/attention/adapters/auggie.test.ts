import { describe, expect, it } from "vitest";
import {
	auggieAdapter,
	readAuggieScreen,
} from "../../../../services/attention/detector/adapters/auggie";
import { resolveAdapter } from "../../../../services/attention/detector/adapters/index";
import { loadFrame } from "./load-frame";

// Auggie was only recorded signed out (tier no-login).
describe("Auggie adapter (signed-out screens only)", () => {
	it("auggie.trust-dialog: 'Do you trust this folder?' with its choice list is waiting", () => {
		expect(readAuggieScreen(loadFrame("auggie", "trust-dialog"))).toMatchObject(
			{
				state: "waiting",
				rule: "auggie.trust-dialog",
			},
		);
	});

	it("auggie.login: the 'Login to continue' page is waiting, not the answered trust dialog above it", () => {
		const frame = loadFrame("auggie", "login-page");
		expect(readAuggieScreen(frame)).toMatchObject({
			state: "waiting",
			rule: "auggie.login",
		});
	});

	it("is resolved by binary name", () => {
		expect(resolveAdapter("auggie")).toBe(auggieAdapter);
	});
});
