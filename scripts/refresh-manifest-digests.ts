import { createHash } from "node:crypto";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	type ArtifactDigest,
	refreshManifestDigests,
} from "../shared/update/refresh-manifest-digests.js";

function digestFile(path: string): ArtifactDigest {
	return {
		sha512: createHash("sha512").update(readFileSync(path)).digest("base64"),
		size: statSync(path).size,
	};
}

/** Rewrites `manifestPath` in place from the artifacts next to it. */
export function refreshManifestFile(manifestPath: string): void {
	const dir = dirname(manifestPath);
	const refreshed = refreshManifestDigests(
		readFileSync(manifestPath, "utf8"),
		(name) => {
			if (basename(name) !== name) {
				throw new Error(`expected a bare file name, got ${name}`);
			}
			return digestFile(join(dir, name));
		},
	);
	writeFileSync(manifestPath, refreshed);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const manifest = process.argv[2];
	if (!manifest) {
		console.error(
			"usage: tsx scripts/refresh-manifest-digests.ts <latest-mac.yml>",
		);
		process.exit(2);
	}
	refreshManifestFile(manifest);
	process.stdout.write(`refreshed digests in ${manifest}\n`);
}
