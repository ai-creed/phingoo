import { describe, expect, it } from "vitest";
import {
	ampAdapter,
	readAmpScreen,
} from "../../../../services/attention/detector/adapters/amp";
import { resolveAdapter } from "../../../../services/attention/detector/adapters/index";
import { loadFrame } from "./load-frame";

// Amp was only recorded signed out (tier no-login).
describe("Amp adapter (signed-out screens only)", () => {
	it("amp.login-prompt: the open 'Would you like to log in to Amp?' question is waiting", () => {
		expect(readAmpScreen(loadFrame("amp", "login-prompt"))).toMatchObject({
			state: "waiting",
			rule: "amp.login-prompt",
		});
	});

	it("is no longer waiting once the question was answered", () => {
		const frame = loadFrame("amp", "login-answered");
		expect(frame.lines.join("\n")).toMatch(/Would you like to log in to Amp\?/);
		expect(readAmpScreen(frame).state).not.toBe("waiting");
	});

	it("is resolved by binary name", () => {
		expect(resolveAdapter("amp")).toBe(ampAdapter);
	});
});
