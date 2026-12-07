import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { load as parseYaml } from "js-yaml";
import { updateDownloadsModule } from "../../../../scripts/ci/update-ai-creed-downloads.mjs";

// The shape of ai-creed's src/data/ai14all-downloads.ts: the only place the
// site's download version and asset file names live.
const MODULE = `const VERSION = "1.9.1";
const ASSET_PREFIX = "ai-14all";
const BASE = \`https://github.com/ai-creed/phingoo/releases/download/v\${VERSION}\`;

export const AI14ALL_DOWNLOADS = {
	version: VERSION,
	releasePageUrl: "https://github.com/ai-creed/phingoo/releases/latest",
	assets: {
		macUniversal: { label: "mac", url: \`\${BASE}/\${ASSET_PREFIX}-\${VERSION}-universal.dmg\` },
		macArm64: { label: "arm", url: \`\${BASE}/\${ASSET_PREFIX}-\${VERSION}-arm64.dmg\` },
		windowsX64: { label: "win", url: \`\${BASE}/\${ASSET_PREFIX}-\${VERSION}-x64-Setup.exe\` },
	},
} as const;
`;

describe("updateDownloadsModule", () => {
	it("pins the released version and the phingoo asset names", () => {
		const out = updateDownloadsModule(MODULE, "1.12.0");
		expect(out).toContain('const VERSION = "1.12.0";');
		expect(out).toContain('const ASSET_PREFIX = "phingoo";');
		expect(out).not.toContain("1.9.1");
		expect(out).not.toContain('"ai-14all"');
		// Nothing else changes.
		expect(
			out.replace('"1.12.0"', '"1.9.1"').replace('"phingoo";', '"ai-14all";'),
		).toBe(MODULE);
	});

	it("is idempotent for the same version", () => {
		const once = updateDownloadsModule(MODULE, "1.12.0");
		expect(updateDownloadsModule(once, "1.12.0")).toBe(once);
	});

	it("fails loudly when the module no longer has the expected lines", () => {
		expect(() =>
			updateDownloadsModule(
				MODULE.replace("const VERSION", "let VERSION"),
				"1.12.0",
			),
		).toThrow(/VERSION/);
		expect(() =>
			updateDownloadsModule(
				MODULE.replace("const ASSET_PREFIX", "const PREFIX"),
				"1.12.0",
			),
		).toThrow(/ASSET_PREFIX/);
	});

	it("refuses a version that is not a stable x.y.z", () => {
		expect(() => updateDownloadsModule(MODULE, "1.12.0-beta.1")).toThrow(
			/version/,
		);
		expect(() => updateDownloadsModule(MODULE, "v1.12.0")).toThrow(/version/);
	});
});

type Step = { name?: string; if?: string; run?: string };

describe("release.yml site publish", () => {
	const workflow = parseYaml(
		readFileSync(".github/workflows/release.yml", "utf8"),
	) as { jobs: { release: { steps: Step[] } } };
	const steps = workflow.jobs.release.steps;
	const index = (name: string) => steps.findIndex((s) => s.name === name);
	const publish = steps[index("Publish manifest and downloads to ai-creed")];

	it("updates and stages the site's downloads module with the release version", () => {
		expect(publish?.run).toContain(
			'node "$GITHUB_WORKSPACE/scripts/ci/update-ai-creed-downloads.mjs" src/data/ai14all-downloads.ts "$target"',
		);
		expect(publish?.run).toMatch(
			/git add public\/phingoo\/latest-mac\.yml src\/data\/ai14all-downloads\.ts/,
		);
	});

	it("runs only for a tag push, after every downloads asset is on the Release", () => {
		expect(publish?.if).toBe("github.event_name == 'push'");
		const release = index("Create or refresh GitHub Release");
		const waitWindows = index("Wait for the Windows installer on the Release");
		expect(release).toBeGreaterThanOrEqual(0);
		expect(waitWindows).toBeGreaterThan(release);
		expect(index("Publish manifest and downloads to ai-creed")).toBeGreaterThan(
			waitWindows,
		);
		expect(steps[waitWindows].if).toBe("github.event_name == 'push'");
		expect(steps[waitWindows].run).toContain(
			"phingoo-${{ steps.resolve.outputs.version }}-x64-Setup.exe",
		);
	});

	it("refreshes manifest digests after signing and before the rewrite", () => {
		const refresh = index("Refresh manifest digests from the signed artifacts");
		expect(refresh).toBeGreaterThan(index("Verify signature & notarization"));
		expect(refresh).toBeGreaterThan(index("Sign + notarize + staple DMG"));
		expect(refresh).toBeLessThan(index("Rewrite manifest to published form"));
		expect(steps[refresh].run).toBe(
			"pnpm exec tsx scripts/refresh-manifest-digests.ts release/latest-mac.yml",
		);
	});

	it("creates or joins the Release through the race-safe script", () => {
		const create = steps[index("Create or refresh GitHub Release")];
		expect(create.run).toContain("bash scripts/ci/release-create-upload.sh");
		expect(create.run).not.toMatch(/gh release (create|view)/);
	});
});

describe("release-windows.yml upload", () => {
	it("creates or joins the Release through the race-safe script", () => {
		const workflow = parseYaml(
			readFileSync(".github/workflows/release-windows.yml", "utf8"),
		) as { jobs: Record<string, { steps: Step[] }> };
		const runs = Object.values(workflow.jobs)
			.flatMap((j) => j.steps)
			.map((s) => s.run ?? "")
			.filter((r) => r.includes("release"));
		expect(runs.join("\n")).not.toMatch(/gh release create/);
		expect(
			runs.some((r) => r.includes("scripts/ci/release-create-upload.sh")),
		).toBe(true);
	});
});
