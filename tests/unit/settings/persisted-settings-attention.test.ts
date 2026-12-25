import { describe, expect, it } from "vitest";
import {
	DEFAULT_PERSISTED_SETTINGS,
	PersistedSettingsV1Schema,
	SettingsPatchSchema,
} from "../../../shared/models/persisted-settings";

describe("attention settings", () => {
	it("defaults to the screen detector, notifications + sound on, waiting only", () => {
		expect(DEFAULT_PERSISTED_SETTINGS.attention).toEqual({
			detector: "screen",
			notifications: true,
			sound: true,
			notifyWaiting: true,
			notifyFailed: false,
			notifyDone: false,
		});
	});

	it("fills the group in for a settings file written before it existed", () => {
		const parsed = PersistedSettingsV1Schema.parse({
			version: 1,
			theme: "dark",
		});
		expect(parsed.attention).toEqual(DEFAULT_PERSISTED_SETTINGS.attention);
	});

	it("fills in fields missing from a partial stored group", () => {
		const parsed = PersistedSettingsV1Schema.parse({
			version: 1,
			attention: { detector: "legacy" },
		});
		expect(parsed.attention.detector).toBe("legacy");
		expect(parsed.attention.notifyWaiting).toBe(true);
	});

	it("rejects an unknown detector", () => {
		expect(
			SettingsPatchSchema.safeParse({ attention: { detector: "magic" } })
				.success,
		).toBe(false);
	});

	it("a sub-patch leaves the other keys absent (deep-merge safety)", () => {
		expect(SettingsPatchSchema.parse({ attention: { sound: false } })).toEqual({
			attention: { sound: false },
		});
	});
});
