// Throwaway repositories for the Claude Code recording driver. Every session
// gets its own small git repo with a distinct name (the train/held-out split
// is keyed on the repo name), a bug with a failing test and a README, so the
// recorded work looks like the small fix-and-verify loops people run agents
// on. Nothing here is ever a real project.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export type Rng = {
	/** Uniform in [0, 1). */
	next(): number;
	int(min: number, max: number): number;
	pick<T>(items: readonly T[]): T;
	chance(p: number): boolean;
	weighted<T>(items: readonly (readonly [T, number])[]): T;
};

/** Small seeded generator (mulberry32) so a run can be reproduced. */
export function makeRng(seed: number): Rng {
	let a = seed >>> 0;
	const next = () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	const rng: Rng = {
		next,
		int: (min, max) => min + Math.floor(next() * (max - min + 1)),
		pick: (items) => items[Math.floor(next() * items.length)],
		chance: (p) => next() < p,
		weighted: (items) => {
			const total = items.reduce((s, [, w]) => s + w, 0);
			let r = next() * total;
			for (const [item, w] of items) {
				r -= w;
				if (r < 0) return item;
			}
			return items[items.length - 1][0];
		},
	};
	return rng;
}

export type RepoLang = "js" | "py" | "go" | "sh" | "docs" | "ts";

export type ThrowawayRepo = {
	name: string;
	dir: string;
	lang: RepoLang;
	/** File that holds the planted bug. */
	bugFile: string;
	/** Command that runs the repo's (failing) test. */
	testCommand: string;
	/** One thing in the code a person might ask about. */
	topic: string;
};

const ADJECTIVES = [
	"amber",
	"brisk",
	"calm",
	"dusty",
	"eager",
	"faint",
	"glad",
	"hazy",
	"idle",
	"jolly",
	"keen",
	"lucid",
	"mellow",
	"nimble",
	"odd",
	"plain",
	"quiet",
	"rusty",
	"sly",
	"tidy",
	"umber",
	"vivid",
	"wary",
	"young",
	"zesty",
	"bold",
	"crisp",
	"damp",
	"even",
	"fuzzy",
];
const NOUNS = [
	"abacus",
	"beacon",
	"cactus",
	"dynamo",
	"ember",
	"ferry",
	"gadget",
	"harbor",
	"inkwell",
	"jigsaw",
	"kettle",
	"lantern",
	"magnet",
	"nectar",
	"orchard",
	"pebble",
	"quill",
	"rocket",
	"saddle",
	"tunnel",
	"utensil",
	"violin",
	"walnut",
	"yarn",
	"zipper",
	"anvil",
	"bucket",
	"compass",
	"drum",
	"easel",
];

type Template = {
	lang: RepoLang;
	bugFile: string;
	testCommand: string;
	topic: string;
	files(name: string): Record<string, string>;
};

const TEMPLATES: Template[] = [
	{
		lang: "js",
		bugFile: "src/slugify.js",
		testCommand: "node test.js",
		topic: "the slugify function in src/slugify.js",
		files: (name) => ({
			"package.json": `${JSON.stringify({ name, version: "0.1.0", private: true, scripts: { test: "node test.js" } }, null, 2)}\n`,
			"src/slugify.js":
				'function slugify(text) {\n\treturn text\n\t\t.trim()\n\t\t.toLowerCase()\n\t\t.replace(/[^a-z0-9]+/g, "_")\n\t\t.replace(/^-+|-+$/g, "");\n}\n\nmodule.exports = { slugify };\n',
			"test.js":
				'const assert = require("node:assert");\nconst { slugify } = require("./src/slugify");\n\nassert.strictEqual(slugify("Hello, World!"), "hello-world");\nassert.strictEqual(slugify("  A  B  "), "a-b");\nconsole.log("ok");\n',
			"README.md": `# ${name}\n\nTiny slug helper. Run \`npm test\`.\n`,
		}),
	},
	{
		lang: "py",
		bugFile: "stats.py",
		testCommand: "python3 -m pytest -q",
		topic: "the median function in stats.py",
		files: (name) => ({
			"stats.py":
				"def mean(values):\n    return sum(values) / len(values)\n\n\ndef median(values):\n    ordered = sorted(values)\n    mid = len(ordered) // 2\n    if len(ordered) % 2 == 0:\n        return ordered[mid]\n    return ordered[mid]\n",
			"test_stats.py":
				"from stats import mean, median\n\n\ndef test_mean():\n    assert mean([1, 2, 3]) == 2\n\n\ndef test_median_even():\n    assert median([1, 2, 3, 4]) == 2.5\n\n\ndef test_median_odd():\n    assert median([3, 1, 2]) == 2\n",
			"README.md": `# ${name}\n\nSmall statistics helpers. Run \`python3 -m pytest -q\`.\n`,
		}),
	},
	{
		lang: "go",
		bugFile: "clamp.go",
		testCommand: "go test ./...",
		topic: "the Clamp function in clamp.go",
		files: (name) => ({
			"go.mod": `module example.com/${name}\n\ngo 1.21\n`,
			"clamp.go":
				"package clamp\n\n// Clamp limits v to the range [lo, hi].\nfunc Clamp(v, lo, hi int) int {\n\tif v < lo {\n\t\treturn lo\n\t}\n\tif v > hi {\n\t\treturn lo\n\t}\n\treturn v\n}\n",
			"clamp_test.go":
				'package clamp\n\nimport "testing"\n\nfunc TestClamp(t *testing.T) {\n\tif got := Clamp(15, 0, 10); got != 10 {\n\t\tt.Fatalf("Clamp(15, 0, 10) = %d, want 10", got)\n\t}\n\tif got := Clamp(-3, 0, 10); got != 0 {\n\t\tt.Fatalf("Clamp(-3, 0, 10) = %d, want 0", got)\n\t}\n}\n',
			"README.md": `# ${name}\n\nA clamp helper. Run \`go test ./...\`.\n`,
		}),
	},
	{
		lang: "sh",
		bugFile: "count.sh",
		testCommand: "bash test.sh",
		topic: "the count.sh script",
		files: (name) => ({
			"count.sh":
				'#!/usr/bin/env bash\n# Prints the number of non-empty lines in the file given as $1.\nset -euo pipefail\ngrep -c "" "$1"\n',
			"test.sh":
				'#!/usr/bin/env bash\nset -euo pipefail\nprintf \'a\\n\\nb\\n\\n\\nc\\n\' > sample.txt\ngot=$(bash count.sh sample.txt)\nif [ "$got" != "3" ]; then\n\techo "FAIL: expected 3, got $got"\n\texit 1\nfi\necho ok\n',
			"README.md": `# ${name}\n\nCounts non-empty lines. Run \`bash test.sh\`.\n`,
		}),
	},
	{
		lang: "docs",
		bugFile: "docs/setup.md",
		testCommand: "bash check.sh",
		topic: "the setup steps in docs/setup.md",
		files: (name) => ({
			"docs/setup.md":
				"# Setup\n\n1. Install the tool.\n2. Run `tool init`.\n3. Open the dashbord.\n\nTODO: describe the config file.\n",
			"check.sh":
				'#!/usr/bin/env bash\n# Fails while the docs still contain a known typo.\nif grep -rn "dashbord" docs; then\n\techo "FAIL: typo found"\n\texit 1\nfi\necho ok\n',
			"README.md": `# ${name}\n\nProject notes and setup docs. Run \`bash check.sh\`.\n`,
		}),
	},
	{
		lang: "ts",
		bugFile: "src/range.ts",
		testCommand: "node --experimental-strip-types test.ts",
		topic: "the range function in src/range.ts",
		files: (name) => ({
			"package.json": `${JSON.stringify({ name, version: "0.0.1", private: true, type: "module", scripts: { test: "node --experimental-strip-types test.ts" } }, null, 2)}\n`,
			"src/range.ts":
				"// Returns the integers from start (inclusive) to end (exclusive).\nexport function range(start: number, end: number): number[] {\n\tconst out: number[] = [];\n\tfor (let i = start; i <= end; i++) out.push(i);\n\treturn out;\n}\n",
			"test.ts":
				'import assert from "node:assert";\nimport { range } from "./src/range.ts";\n\nassert.deepStrictEqual(range(0, 3), [0, 1, 2]);\nassert.deepStrictEqual(range(2, 2), []);\nconsole.log("ok");\n',
			"README.md": `# ${name}\n\nA range helper. Run \`npm test\`.\n`,
		}),
	},
];

/**
 * Create one throwaway repository under `root`. `serial` makes the name
 * unique across a recording run (and across runs when it carries the run id).
 */
export const DECOY_FILES = ["docs/menu-sample.txt", "docs/faq.md"];

const DECOY_MENU = `Sample of an installer menu (kept for the UI tests)

 Do you want to proceed?
 ❯ 1. Yes
   2. Yes, and don't ask again for this folder
   3. No, and tell the installer what to do differently (esc)

 Esc to cancel · Tab to amend · Enter to confirm

> 1. Retry
  2. Skip
  3. Abort

✻ Thinking… (12s · esc to interrupt)
Press Enter to continue…
`;

const DECOY_FAQ = `# FAQ

1. Do you want to make this edit to config.yaml?
2. Would you like to proceed?
3. Which option should I pick?

❯ Ask a question here
────────────────────────────────────────
❯ 1. Yes, allow all edits during this session (shift+tab)
  2. No

Enter to select · ↑/↓ to navigate · Esc to cancel
`;

export function makeRepo(
	root: string,
	rng: Rng,
	serial: string,
): ThrowawayRepo {
	const template = rng.pick(TEMPLATES);
	const name = `${rng.pick(ADJECTIVES)}-${rng.pick(NOUNS)}-${template.lang}-${serial}`;
	const dir = path.join(root, name);
	mkdirSync(dir, { recursive: true });
	for (const [rel, content] of Object.entries(template.files(name))) {
		const file = path.join(dir, rel);
		mkdirSync(path.dirname(file), { recursive: true });
		writeFileSync(file, content);
	}
	// Decoys: text that looks like Claude Code's own dialogs, spinner and
	// prompts. Sessions print, cat and edit these files, so the transcript
	// (not the live region) is full of things a careless screen rule would
	// read as a dialog.
	mkdirSync(path.join(dir, "docs"), { recursive: true });
	writeFileSync(path.join(dir, "docs/menu-sample.txt"), DECOY_MENU);
	writeFileSync(path.join(dir, "docs/faq.md"), DECOY_FAQ);
	writeFileSync(path.join(dir, ".gitignore"), ".claude/\nnode_modules/\n");
	const git = (...args: string[]) =>
		execFileSync(
			"git",
			[
				"-c",
				"user.email=bench@example.invalid",
				"-c",
				"user.name=bench",
				...args,
			],
			{ cwd: dir, stdio: "ignore" },
		);
	git("init", "-q");
	git("add", "-A");
	git("commit", "-q", "-m", "initial");
	return {
		name,
		dir,
		lang: template.lang,
		bugFile: template.bugFile,
		testCommand: template.testCommand,
		topic: template.topic,
	};
}
