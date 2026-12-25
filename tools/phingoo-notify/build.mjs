#!/usr/bin/env node
// Bundles the standalone notifier into one file:
//   node tools/phingoo-notify/build.mjs   ->  tools/phingoo-notify/dist/phingoo-notify.mjs
//
// The bundle contains the detector, hook receiver, installer and transcript
// code from services/attention/ plus @xterm/headless. node-pty stays external
// (it is a native module) and is the package's only runtime dependency.
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..", "..");
const require = createRequire(path.join(repo, "package.json"));

// esbuild is not a direct dependency of the app; it ships with Vite.
function loadEsbuild() {
	try {
		return require("esbuild");
	} catch {
		const viaVite = createRequire(require.resolve("vite/package.json"));
		return viaVite("esbuild");
	}
}

const esbuild = loadEsbuild();
const outfile = path.join(here, "dist", "phingoo-notify.mjs");
await esbuild.build({
	entryPoints: [path.join(here, "src", "bin.ts")],
	outfile,
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node20",
	external: ["node-pty"],
	// Same reason as scripts/tsconfig.tsx.json: the CJS entry of
	// @xterm/headless hides its named exports from static analysis.
	alias: {
		"@xterm/headless": path.join(
			repo,
			"node_modules/@xterm/headless/lib-headless/xterm-headless.mjs",
		),
	},
	banner: {
		js: '#!/usr/bin/env node\nimport { createRequire as __phingooCreateRequire } from "node:module";\nconst require = __phingooCreateRequire(import.meta.url);',
	},
	legalComments: "none",
	logLevel: "info",
});
