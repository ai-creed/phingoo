// @vitest-environment node
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { findHits } from "./helpers/source-scan";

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

// path -> reason, plus an optional pattern every matching line must satisfy
const ALLOWED: Record<string, { reason: string; line?: RegExp }> = {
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
		line: /~\/Dev\/ai-14all/,
	},
};

describe("legacy name source scan", () => {
	it("finds the old name only in the listed files", () => {
		expect(findHits(repoRoot, SCAN_DIRS, LEGACY_NAME)).toEqual(
			Object.keys(ALLOWED).sort(),
		);
	});

	it("a listed file with a line pattern has no other use of the old name", () => {
		for (const [path, { line }] of Object.entries(ALLOWED)) {
			if (!line) {
				continue;
			}
			const lines = readFileSync(join(repoRoot, path), "utf8")
				.split("\n")
				.filter((text) => LEGACY_NAME.test(text));
			expect(lines.length, path).toBeGreaterThan(0);
			for (const text of lines) {
				expect(text, path).toMatch(line);
			}
		}
	});
});
