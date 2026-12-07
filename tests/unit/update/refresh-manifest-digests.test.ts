import { createHash } from "node:crypto";
import {
	appendFileSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { load as parseYaml } from "js-yaml";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { refreshManifestDigests } from "../../../shared/update/refresh-manifest-digests.js";
import { refreshManifestFile } from "../../../scripts/refresh-manifest-digests.js";
import { rewriteManifest } from "../../../shared/update/rewrite-manifest.js";

const digest = (bytes: Buffer | string) =>
	createHash("sha512").update(bytes).digest("base64");

type Manifest = {
	path: string;
	sha512: string;
	files: { url: string; sha512: string; size: number }[];
};

describe("refreshManifestDigests", () => {
	const EMITTED = `version: 0.1.0
releaseDate: '2026-04-24T10:00:00.000Z'
path: phingoo-0.1.0-arm64-mac.zip
sha512: emlw
files:
  - url: phingoo-0.1.0-arm64-mac.zip
    sha512: emlw
    size: 3
  - url: phingoo-0.1.0-arm64.dmg
    sha512: c3RhbGU=
    size: 5
`;

	it("replaces every files[] digest and size, and the top-level digest of path", () => {
		const out = parseYaml(
			refreshManifestDigests(EMITTED, (name) =>
				name.endsWith(".dmg")
					? { sha512: "bmV3LWRtZw==", size: 9 }
					: { sha512: "bmV3LXppcA==", size: 4 },
			),
		) as Manifest;
		expect(out.files).toEqual([
			{ url: "phingoo-0.1.0-arm64-mac.zip", sha512: "bmV3LXppcA==", size: 4 },
			{ url: "phingoo-0.1.0-arm64.dmg", sha512: "bmV3LWRtZw==", size: 9 },
		]);
		expect(out.path).toBe("phingoo-0.1.0-arm64-mac.zip");
		expect(out.sha512).toBe("bmV3LXppcA==");
	});

	it("fails when a listed artifact is missing", () => {
		expect(() =>
			refreshManifestDigests(EMITTED, (name) => {
				throw new Error(`ENOENT ${name}`);
			}),
		).toThrow(/phingoo-0\.1\.0-arm64-mac\.zip/);
	});
});

describe("refreshManifestFile, with a DMG changed after the manifest was written", () => {
	let dir: string;
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "refresh-manifest-"));
	});
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	it("publishes the digest and size of the final (signed + stapled) bytes", () => {
		const zip = "zip-bytes";
		const dmgBefore = "dmg-before-signing";
		writeFileSync(join(dir, "phingoo-0.1.0-universal-mac.zip"), zip);
		writeFileSync(join(dir, "phingoo-0.1.0-universal.dmg"), dmgBefore);
		// What electron-builder emits at packaging time, before the DMG is signed.
		writeFileSync(
			join(dir, "latest-mac.yml"),
			`version: 0.1.0
releaseDate: '2026-04-24T10:00:00.000Z'
path: phingoo-0.1.0-universal-mac.zip
sha512: ${digest(zip)}
files:
  - url: phingoo-0.1.0-universal-mac.zip
    sha512: ${digest(zip)}
    size: ${zip.length}
  - url: phingoo-0.1.0-universal.dmg
    sha512: ${digest(dmgBefore)}
    size: ${dmgBefore.length}
`,
		);
		// Signing + stapling rewrites the DMG.
		appendFileSync(
			join(dir, "phingoo-0.1.0-universal.dmg"),
			"+signature+ticket",
		);
		const dmgAfter = readFileSync(join(dir, "phingoo-0.1.0-universal.dmg"));

		refreshManifestFile(join(dir, "latest-mac.yml"));

		const raw = readFileSync(join(dir, "latest-mac.yml"), "utf8");
		const refreshed = parseYaml(raw) as Manifest;
		const dmgEntry = refreshed.files.find((f) => f.url.endsWith(".dmg"));
		expect(dmgEntry).toEqual({
			url: "phingoo-0.1.0-universal.dmg",
			sha512: digest(dmgAfter),
			size: dmgAfter.length,
		});
		expect(digest(dmgAfter)).not.toBe(digest(dmgBefore));
		// The published manifest's top-level pointer carries the final digest.
		const published = parseYaml(rewriteManifest(raw, "0.1.0")) as Manifest;
		expect(published.path).toMatch(/phingoo-0\.1\.0-universal\.dmg$/);
		expect(published.sha512).toBe(digest(dmgAfter));
	});
});
