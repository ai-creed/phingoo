// @vitest-environment node
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
	findHits,
	nameLines,
	nameUses,
	withoutComments,
} from "./helpers/source-scan";

const repoRoot = resolve(__dirname, "../../..");
const LEGACY_NAME = /ai-?_?14all/i;
const SCAN_DIRS = [
	"electron",
	"services",
	"shared",
	"src",
	"assets",
	"scripts",
];

// path -> reason. An entry with `comment` may hold the old name only in
// comments: `uses` is the exact list of uses in the file (see nameUses),
// `lines` the exact text of each line that holds one, and the file with its
// comments removed must hold none. One more use, the same use moved into code,
// or a reworded line fails.
type Allowed = {
	reason: string;
	comment?: { uses: string[]; lines: string[] };
};
const ALLOWED: Record<string, Allowed> = {
	"services/platform/legacy-migration/legacy-app-probe.ts": {
		reason: "ai-14all data migration",
	},
	"services/platform/legacy-migration/legacy-data-migration.ts": {
		reason: "ai-14all data migration",
	},
	"services/platform/legacy-migration/migration-marker.ts": {
		reason: "ai-14all data migration",
	},
	"services/platform/legacy-migration/post-migration-cleanup.ts": {
		reason: "ai-14all data migration",
	},
	"services/platform/legacy-migration/set-aside-notices.ts": {
		reason: "ai-14all data migration",
	},
	"shared/contracts/agent-surface.ts": { reason: "LEGACY_MCP_SERVER_NAME" },
	"shared/contracts/terminal-env.ts": {
		reason: "LEGACY_TERMINAL_SESSION_ENV_VAR",
	},
	"shared/env/read-env.ts": { reason: "AI14ALL_ env fallback" },
	"services/git/git-service.ts": {
		reason: "old ai14all.repoId git config key",
	},
	"services/review/agent-skill-installer/skill-asset.ts": {
		reason: "old skill ids",
	},
	"services/review/agent-skill-installer/claude-provider.ts": {
		reason: "old-install label",
	},
	"services/review/agent-skill-installer/codex-provider.ts": {
		reason: "old-install label",
	},
	"src/features/review/components/IncompleteInstallBanner.tsx": {
		reason: "text that explains the rename",
	},
	"src/features/review/components/AgentInstallModal.tsx": {
		reason: "text that explains the rename",
	},
	"electron/main/e2e-user-data.ts": {
		reason: "comment documenting the env fallback",
	},
	"scripts/dump-attention-log.mjs": {
		reason: "comment documenting the env fallback",
	},
	"src/lib/migrate-legacy-storage.ts": {
		reason: "reads the old localStorage keys",
	},
	"services/plugins/samantha/samantha-connector-client.ts": {
		reason: "step 5: Samantha connector contract",
	},
	"services/plugins/samantha/samantha-driver.ts": {
		reason: "step 5: Samantha connector contract",
	},
	"services/plugins/samantha/command-types.ts": {
		reason: "step 5: Samantha contract comment",
	},
	"services/plugins/samantha/observe-types.ts": {
		reason: "step 5: Samantha contract comment",
	},
	"scripts/ci/update-ai-creed-downloads.mjs": {
		reason: "step 4: website downloads module name",
	},
	"services/usage/worktree-map.ts": {
		reason: "comment about the operator's folder",
		comment: {
			uses: ["~/Dev/ai-14all"],
			lines: [
				"// SIBLING repos that merely share a parent — e.g. ~/Dev/ai-14all and ~/Dev/ai-whisper",
			],
		},
	},
};

describe("legacy name source scan", () => {
	it("finds the old name only in the listed files", () => {
		expect(findHits(repoRoot, SCAN_DIRS, LEGACY_NAME)).toEqual(
			Object.keys(ALLOWED).sort(),
		);
	});

	it("a comment-only file has exactly its listed uses, on the listed comment lines, and none in code", () => {
		for (const [path, { comment }] of Object.entries(ALLOWED)) {
			if (!comment) {
				continue;
			}
			const content = readFileSync(join(repoRoot, path), "utf8");
			expect(nameUses(content, LEGACY_NAME), path).toEqual(comment.uses);
			expect(nameLines(content, LEGACY_NAME), path).toEqual(comment.lines);
			expect(nameUses(withoutComments(content), LEGACY_NAME), path).toEqual([]);
		}
	});
});

describe("withoutComments", () => {
	const allowedLine =
		"// SIBLING repos share a parent — e.g. ~/Dev/ai-14all and ~/Dev/ai-whisper";

	it("drops a line comment, so a use inside it is gone", () => {
		const content = `${allowedLine}\nexport const a = 1;\n`;
		expect(nameUses(withoutComments(content), LEGACY_NAME)).toEqual([]);
	});

	it("drops a block comment and a trailing comment", () => {
		const content =
			"/* ~/Dev/ai-14all */\nexport const a = 1; // ~/Dev/ai-14all\n";
		expect(nameUses(withoutComments(content), LEGACY_NAME)).toEqual([]);
	});

	it("keeps the path when it moves into a multiline template literal", () => {
		const content = "export const s = `\n~/Dev/ai-14all\n`;\n";
		expect(nameUses(content, LEGACY_NAME)).toEqual(["~/Dev/ai-14all"]);
		expect(nameUses(withoutComments(content), LEGACY_NAME)).toEqual([
			"~/Dev/ai-14all",
		]);
	});

	it("keeps the whole comment line when it is pasted into a template literal", () => {
		const content = `export const s = \`\n${allowedLine}\n\`;\n`;
		expect(nameLines(content, LEGACY_NAME)).toEqual([allowedLine]);
		expect(nameUses(withoutComments(content), LEGACY_NAME)).toEqual([
			"~/Dev/ai-14all",
		]);
	});

	it("keeps the path in a string literal", () => {
		const content = 'export const p = "~/Dev/ai-14all";\n';
		expect(nameUses(withoutComments(content), LEGACY_NAME)).toEqual([
			'"~/Dev/ai-14all";',
		]);
	});

	it("keeps the whole comment line when it is pasted into a type-only template literal", () => {
		const content = `type Note = \`\n${allowedLine}\n\`;\nexport const a = 1;\n`;
		expect(nameUses(content, LEGACY_NAME)).toEqual(["~/Dev/ai-14all"]);
		expect(nameLines(content, LEGACY_NAME)).toEqual([allowedLine]);
		expect(nameUses(withoutComments(content), LEGACY_NAME)).toEqual([
			"~/Dev/ai-14all",
		]);
	});

	it("keeps the path in other type-only syntax", () => {
		const content =
			'type P = "~/Dev/ai-14all";\ninterface Ai14allThing {\n\ta: P;\n}\n';
		expect(nameUses(withoutComments(content), LEGACY_NAME)).toEqual([
			'"~/Dev/ai-14all";',
			"Ai14allThing",
		]);
	});

	it("keeps comment-looking text after a template substitution", () => {
		const content =
			"export const s = `${1} // ~/Dev/ai-14all\n// ~/Dev/ai-14all`;\n";
		expect(nameUses(withoutComments(content), LEGACY_NAME)).toEqual([
			"~/Dev/ai-14all",
			"~/Dev/ai-14all`;",
		]);
	});

	it("drops comments between tokens and at the end of the file", () => {
		const content =
			"export const a = /* ai14all */ 1;\nfunction f(/* AI14ALL_E2E */) {}\n// ~/Dev/ai-14all\n";
		expect(nameUses(withoutComments(content), LEGACY_NAME)).toEqual([]);
	});

	it("leaves everything that is not a comment exactly as written", () => {
		const content =
			"type A = { a: 1 }; // gone\nexport const b: A = { a: 1 };\n";
		expect(withoutComments(content)).toBe(
			"type A = { a: 1 }; \nexport const b: A = { a: 1 };\n",
		);
	});
});

describe("nameLines", () => {
	it("returns each line that holds a use, trimmed, in order", () => {
		const content = "\t// a ~/Dev/ai-14all b\nconst x = 1;\n  // AI14ALL_E2E\n";
		expect(nameLines(content, LEGACY_NAME)).toEqual([
			"// a ~/Dev/ai-14all b",
			"// AI14ALL_E2E",
		]);
	});
});

describe("nameUses", () => {
	const allowedLine =
		"// SIBLING repos share a parent — e.g. ~/Dev/ai-14all and ~/Dev/ai-whisper";

	it("returns the whole token around each use, in order", () => {
		expect(nameUses(`const a = 1;\n${allowedLine}\n`, LEGACY_NAME)).toEqual([
			"~/Dev/ai-14all",
		]);
	});

	it("reports a second line that uses the same path", () => {
		const content = `${allowedLine}\n// see ~/Dev/ai-14all again\n`;
		expect(nameUses(content, LEGACY_NAME)).toEqual([
			"~/Dev/ai-14all",
			"~/Dev/ai-14all",
		]);
	});

	it("reports another old-name use on the allowed line", () => {
		const content = `${allowedLine} (window.ai14all)\n`;
		expect(nameUses(content, LEGACY_NAME)).toEqual([
			"~/Dev/ai-14all",
			"(window.ai14all)",
		]);
	});

	it("reports the old name glued onto the allowed path", () => {
		expect(nameUses("// ~/Dev/ai-14all/AI14ALL_E2E\n", LEGACY_NAME)).toEqual([
			"~/Dev/ai-14all/AI14ALL_E2E",
			"~/Dev/ai-14all/AI14ALL_E2E",
		]);
	});

	it("returns nothing for clean content", () => {
		expect(nameUses("export {};\n", LEGACY_NAME)).toEqual([]);
	});
});
