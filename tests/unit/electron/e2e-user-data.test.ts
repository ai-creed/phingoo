import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { userDataOverride } from "../../../electron/main/e2e-user-data.js";

// Bug: docs/bugreports/bug-memory-insights-defaults-to-empty-run.md
describe("userDataOverride", () => {
	it("still honours an explicit legacy AI14ALL_USER_DATA_PATH", () => {
		const makeTemp = vi.fn(() => "/tmp/unused");
		expect(
			userDataOverride(
				{ AI14ALL_USER_DATA_PATH: "/x/data", PHINGOO_E2E: "1" },
				makeTemp,
			),
		).toBe("/x/data");
		expect(makeTemp).not.toHaveBeenCalled();
	});

	it("uses an explicit PHINGOO_USER_DATA_PATH ahead of the legacy name", () => {
		expect(
			userDataOverride(
				{
					PHINGOO_USER_DATA_PATH: "/x/new",
					AI14ALL_USER_DATA_PATH: "/x/old",
					PHINGOO_E2E: "1",
				},
				() => "/tmp/unused",
			),
		).toBe("/x/new");
	});

	it("gives an e2e launch with no explicit path a fresh temp folder", () => {
		expect(userDataOverride({ PHINGOO_E2E: "1" }, () => "/tmp/e2e-1")).toBe(
			"/tmp/e2e-1",
		);
	});

	it("keeps the real userData for a normal launch", () => {
		const makeTemp = vi.fn(() => "/tmp/unused");
		expect(userDataOverride({}, makeTemp)).toBeNull();
		expect(makeTemp).not.toHaveBeenCalled();
	});

	describe("never lets an e2e launch use the real userData", () => {
		const REAL = "/Users/me/Library/Application Support/ai-14all";
		const resolveReal = (p: string) => p.replace("/link-to-real", REAL);
		const check = (path: string) =>
			userDataOverride(
				{ PHINGOO_E2E: "1", PHINGOO_USER_DATA_PATH: path },
				() => "/tmp/unused",
				{ defaultUserData: REAL, realpath: resolveReal },
			);

		it("refuses the real folder itself, given explicitly or via a spread", () => {
			expect(() => check(REAL)).toThrow(/real userData/);
			expect(() => check(`${REAL}/`)).toThrow(/real userData/);
		});

		it("refuses a folder inside it and a link that resolves to it", () => {
			expect(() => check(`${REAL}/insights`)).toThrow(/real userData/);
			expect(() => check("/link-to-real")).toThrow(/real userData/);
		});

		it("refuses the real folder given under the legacy AI14ALL_ name", () => {
			expect(() =>
				userDataOverride(
					{ PHINGOO_E2E: "1", AI14ALL_USER_DATA_PATH: REAL },
					() => "/tmp/unused",
					{ defaultUserData: REAL, realpath: resolveReal },
				),
			).toThrow(/real userData/);
		});

		it("refuses a child whose name starts with two dots", () => {
			expect(() => check(`${REAL}/..foo`)).toThrow(/real userData/);
			expect(() => check(`${REAL}/..`)).not.toThrow();
		});

		it("accepts a sibling folder that only shares a name prefix", () => {
			expect(check(`${REAL}-e2e`)).toBe(`${REAL}-e2e`);
		});

		it("still lets a normal launch use an explicit path", () => {
			expect(
				userDataOverride({ PHINGOO_USER_DATA_PATH: REAL }, () => "/tmp/x", {
					defaultUserData: REAL,
					realpath: resolveReal,
				}),
			).toBe(REAL);
		});
	});

	describe.skipIf(process.platform === "win32")(
		"with a real symlink to the real userData",
		() => {
			it("refuses a missing child under the link, and creates nothing", () => {
				const root = mkdtempSync(join(tmpdir(), "e2e-userdata-link-"));
				try {
					const real = join(root, "real-userdata");
					mkdirSync(real);
					const link = join(root, "link");
					symlinkSync(real, link);
					const makeTemp = vi.fn(() => "/tmp/unused");
					expect(() =>
						userDataOverride(
							{
								PHINGOO_E2E: "1",
								PHINGOO_USER_DATA_PATH: join(link, "missing", "child"),
							},
							makeTemp,
							{ defaultUserData: real },
						),
					).toThrow(/real userData/);
					expect(makeTemp).not.toHaveBeenCalled();
				} finally {
					rmSync(root, { recursive: true, force: true });
				}
			});

			it("refuses a real child named with two leading dots", () => {
				const root = mkdtempSync(join(tmpdir(), "e2e-userdata-dots-"));
				try {
					const real = join(root, "real-userdata");
					mkdirSync(join(real, "..foo"), { recursive: true });
					expect(() =>
						userDataOverride(
							{ PHINGOO_E2E: "1", PHINGOO_USER_DATA_PATH: join(real, "..foo") },
							() => "/tmp/unused",
							{ defaultUserData: real },
						),
					).toThrow(/real userData/);
				} finally {
					rmSync(root, { recursive: true, force: true });
				}
			});

			it("accepts a missing child under a link to somewhere else", () => {
				const root = mkdtempSync(join(tmpdir(), "e2e-userdata-link-"));
				try {
					const real = join(root, "real-userdata");
					const other = join(root, "other");
					mkdirSync(real);
					mkdirSync(other);
					const link = join(root, "link");
					symlinkSync(other, link);
					const path = join(link, "missing");
					expect(
						userDataOverride(
							{ PHINGOO_E2E: "1", PHINGOO_USER_DATA_PATH: path },
							() => "/tmp/unused",
							{ defaultUserData: real },
						),
					).toBe(path);
				} finally {
					rmSync(root, { recursive: true, force: true });
				}
			});
		},
	);
});
