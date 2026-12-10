import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	clearDismissedCoachmarks,
	readDismissedCoachmarks,
} from "../../../src/features/onboarding/logic/onboarding-storage";
import { migrateLegacyStorage } from "../../../src/lib/migrate-legacy-storage";

// The seven keys the app stores today (spec §2.4), each with a distinct value.
const SEVEN_KEYS: Record<string, string> = {
	"onboarding.tourVersionSeen": "1",
	"onboarding.dismissedCoachmarks": '["sidebar"]',
	pluginsAgentClisCollapsed: "true",
	dismissedInstallGap: '{"claude":"1.2.0"}',
	terminalFontSize: "15",
	collapsedWorkspaces: '["ws-1"]',
	expandedProcessWorktrees: '["wt-1"]',
};

describe("migrateLegacyStorage", () => {
	beforeEach(() => localStorage.clear());

	it("copies each of the seven old keys to the new prefix and leaves every old key", () => {
		for (const [name, value] of Object.entries(SEVEN_KEYS))
			localStorage.setItem(`ai14all.${name}`, value);
		migrateLegacyStorage();
		for (const [name, value] of Object.entries(SEVEN_KEYS)) {
			expect(localStorage.getItem(`phingoo.${name}`)).toBe(value);
			expect(localStorage.getItem(`ai14all.${name}`)).toBe(value);
		}
		expect(localStorage.length).toBe(15); // 7 old + 7 new + the marker
	});

	it("copies an old-prefix key it has never heard of", () => {
		localStorage.setItem("ai14all.somethingNew", "x");
		migrateLegacyStorage();
		expect(localStorage.getItem("phingoo.somethingNew")).toBe("x");
	});

	it("does not overwrite a new key that already exists", () => {
		localStorage.setItem("ai14all.terminalFontSize", "15");
		localStorage.setItem("phingoo.terminalFontSize", "18");
		migrateLegacyStorage();
		expect(localStorage.getItem("phingoo.terminalFontSize")).toBe("18");
	});

	it("ignores keys without the old prefix", () => {
		localStorage.setItem("other.key", "x");
		localStorage.setItem("ai14allnodot", "x");
		migrateLegacyStorage();
		expect(localStorage.getItem("phingoo.key")).toBeNull();
		expect(localStorage.length).toBe(3); // the two above + the marker
	});

	it("writes the marker after copying", () => {
		localStorage.setItem("ai14all.collapsedWorkspaces", "[]");
		migrateLegacyStorage();
		expect(localStorage.getItem("phingoo.legacyStorageMigrated")).toBe("1");
	});

	it("writes the marker on a profile with no old keys", () => {
		migrateLegacyStorage();
		expect(localStorage.getItem("phingoo.legacyStorageMigrated")).toBe("1");
	});

	it("copies nothing once the marker is present, even if a new key is missing", () => {
		localStorage.setItem("ai14all.onboarding.dismissedCoachmarks", '["a"]');
		localStorage.setItem("phingoo.legacyStorageMigrated", "1");
		migrateLegacyStorage();
		expect(
			localStorage.getItem("phingoo.onboarding.dismissedCoachmarks"),
		).toBeNull();
	});

	it("does not throw when storage throws, leaves no marker, and finishes on the next run", () => {
		const data = new Map<string, string>([
			["ai14all.terminalFontSize", "15"],
			["ai14all.collapsedWorkspaces", "[]"],
		]);
		let failWrites = true;
		const storage = {
			get length() {
				return data.size;
			},
			key: (i: number) => [...data.keys()][i] ?? null,
			getItem: (k: string) => data.get(k) ?? null,
			setItem: (k: string, v: string) => {
				if (failWrites && k === "phingoo.collapsedWorkspaces")
					throw new Error("quota");
				data.set(k, v);
			},
			removeItem: (k: string) => void data.delete(k),
			clear: () => data.clear(),
		} as Storage;
		expect(() => migrateLegacyStorage(storage)).not.toThrow();
		expect(data.has("phingoo.legacyStorageMigrated")).toBe(false);
		failWrites = false;
		migrateLegacyStorage(storage);
		expect(data.get("phingoo.terminalFontSize")).toBe("15");
		expect(data.get("phingoo.collapsedWorkspaces")).toBe("[]");
		expect(data.get("phingoo.legacyStorageMigrated")).toBe("1");
	});

	it("a hints reset is not undone by the next launch", () => {
		localStorage.setItem("ai14all.onboarding.dismissedCoachmarks", '["a","b"]');
		migrateLegacyStorage();
		expect(readDismissedCoachmarks()).toEqual(["a", "b"]);
		clearDismissedCoachmarks();
		migrateLegacyStorage(); // next launch
		expect(readDismissedCoachmarks()).toEqual([]);
		expect(localStorage.getItem("ai14all.onboarding.dismissedCoachmarks")).toBe(
			'["a","b"]',
		);
	});

	it("does not throw when reading the global localStorage throws", () => {
		const spy = vi
			.spyOn(globalThis, "localStorage", "get")
			.mockImplementation(() => {
				throw new Error("denied");
			});
		try {
			expect(() => migrateLegacyStorage()).not.toThrow();
		} finally {
			spy.mockRestore();
		}
	});
});
