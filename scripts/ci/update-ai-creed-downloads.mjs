#!/usr/bin/env node
// Point the ai-creed site's downloads module (src/data/ai14all-downloads.ts,
// the only place the site's download version and asset file names live) at a
// released Phingoo version. Run from release.yml's "Publish manifest and
// downloads to ai-creed" step, after every linked asset is on the Release, so
// the site's own check:downloads (asset HEAD + latest tag) passes on deploy.
//
// Fails loudly when the module no longer has the expected lines: a silent
// no-op would leave the site pinned to an older release.

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const VERSION_LINE = /^const VERSION = "[^"]*";$/m;
const PREFIX_LINE = /^const ASSET_PREFIX = "[^"]*";$/m;

export function updateDownloadsModule(raw, version) {
	if (!/^\d+\.\d+\.\d+$/.test(version)) {
		throw new Error(`expected a stable x.y.z version, got "${version}"`);
	}
	if (!VERSION_LINE.test(raw)) {
		throw new Error('downloads module has no `const VERSION = "…";` line');
	}
	if (!PREFIX_LINE.test(raw)) {
		throw new Error('downloads module has no `const ASSET_PREFIX = "…";` line');
	}
	return raw
		.replace(VERSION_LINE, `const VERSION = "${version}";`)
		.replace(PREFIX_LINE, 'const ASSET_PREFIX = "phingoo";');
}

function main() {
	const [file, version] = process.argv.slice(2);
	if (!file || !version) {
		console.error(
			"usage: node scripts/ci/update-ai-creed-downloads.mjs <ai14all-downloads.ts> <x.y.z>",
		);
		process.exit(2);
	}
	writeFileSync(
		file,
		updateDownloadsModule(readFileSync(file, "utf8"), version),
	);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	try {
		main();
	} catch (err) {
		console.error(err.message);
		process.exit(1);
	}
}
