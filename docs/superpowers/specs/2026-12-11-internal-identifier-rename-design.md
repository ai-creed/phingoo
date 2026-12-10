# Internal identifier rename: `ai14all` → `phingoo` — design

Date: 2026-12-11 · Status: approved (2026-12-11) · Follows: `docs/shared/2026-12-05-phingoo-rename-inventory.md` (Tier 2 "internal code names" and "localStorage keys", both deferred there).
Canonical copy: `~/.ai-pref-nsync/local-docs/ai-14all/specs/2026-12-11-internal-identifier-rename-design.md` · Repo mirror: this file.

## Intent

The product has been Phingoo since 2.0.0, but the code still calls itself `ai14all` in about 150 source files and 166 test files: the renderer bridge (`window.ai14all`), type and class names, test-only env vars, temp-file suffixes, localStorage keys and a handful of comments and docs. None of it is visible to a user, with one exception (§2.7). It is confusing to read and it makes every search for a real leftover noisy.

This change renames those identifiers to `phingoo`. Afterwards the old name appears in the app's source only where it has to: the code that reads data, env vars or agent configs written by ai-14all.

Success: the app behaves exactly as before for a user upgrading from 2.0.0 or from any ai-14all version, a source scan finds the old name only in an explicit list of legacy files, and the full unit and e2e suites pass.

## Non-goals

- Samantha connector id, label, routes and descriptions (`services/plugins/samantha/*`, `vitest.integration.config.ts`). That is a contract with another program and is cleanup step 5.
- Website files and `release.yml`'s reference to `src/data/ai14all-downloads.ts`, and `scripts/ci/update-ai-creed-downloads.mjs`. That is cleanup step 4.
- `xavier` identifiers in XBP code. They are intentional.
- Any change to what the legacy code accepts. Every old name the app reads today, it still reads.
- Historical documents: `CHANGELOG.md`, `docs/superpowers/specs/*`, `docs/superpowers/plans/*`, `docs/design-specs/*`, `docs/shared/project_ai_14all_spike.md`, the rename inventory itself.
- The local folder name and the `~/Dev/ai-14all` path in comments that describe the operator's machine (`services/usage/worktree-map.ts:35`).

## 1. What stays on the old name (the legacy list)

These read or name things that exist outside this version of the app. They keep the old name, unchanged in behaviour:

| Where | Why it stays |
|---|---|
| `services/platform/legacy-migration/*` | Finds and moves the ai-14all data folder, logs, cache and running app. |
| `shared/contracts/agent-surface.ts` `LEGACY_MCP_SERVER_NAME` | Old MCP server name in agent configs. |
| `shared/contracts/terminal-env.ts` `LEGACY_TERMINAL_SESSION_ENV_VAR` | Old env var still injected into terminals. |
| `shared/env/read-env.ts` | `PHINGOO_<name>` with fallback to `AI14ALL_<name>`. |
| `services/git/git-service.ts` | Reads and unsets the old `ai14all.repoId` git config key. |
| `services/review/agent-skill-installer/skill-asset.ts`, `claude-provider.ts`, `codex-provider.ts` | Old skill ids and the "old ai-14all" label for installed copies. |
| `src/features/review/components/IncompleteInstallBanner.tsx`, `AgentInstallModal.tsx` | User-facing text that explains the rename. |
| `electron/main/e2e-user-data.ts`, `scripts/dump-attention-log.mjs` | Comments that document the env fallback. |
| The new localStorage migration module (§2.4) | Reads the old keys. |
| `README.md`, `CLA.md` | "Formerly ai-14all". |

Tests of these files keep the old name too.

## 2. What is renamed

### 2.1 Renderer bridge

- `contextBridge.exposeInMainWorld("ai14all", api)` → `"phingoo"` (`electron/preload/index.ts:732`); `window.ai14all` → `window.phingoo` everywhere; `Ai14AllDesktopApi` → `PhingooDesktopApi` (`src/types/global.d.ts` and all imports).
- No alias for `window.ai14all` is kept. The preload and the renderer ship in the same build, so nothing outside the build reads it.

### 2.2 Class, constant and file names

- `services/mcp/ai14all-mcp-server.ts` → `services/mcp/phingoo-mcp-server.ts`; `Ai14allMcpServer` → `PhingooMcpServer`; `AI14ALL_MCP_INSTRUCTIONS` → `PHINGOO_MCP_INSTRUCTIONS`. Test files move to match (AGENTS.md test layout rule).
- `createAi14allConformanceHarness` → `createPhingooConformanceHarness` (`services/xbp/xbp-conformance-harness.ts`), and its comments.
- Utility process names `ai14all-insights` and `ai14all-usage` → `phingoo-insights`, `phingoo-usage` (`electron/main/services/insights-host.ts:268`, `usage-host.ts:101`). These are process labels only.
- `__AI14ALL_PATH__` marker → `__PHINGOO_PATH__` (`services/plugins/shell-path.ts:12`). It is written and parsed within one command.
- Font family `"AI14All Terminal Powerline"` → `"Phingoo Terminal Powerline"` in `src/styles/base.css` and `src/features/terminals/logic/terminal-registry.ts:24`. It is the name of an `@font-face` the app declares itself; it is not saved anywhere.
- Temp-folder prefixes `ai14all-e2e-userdata-`, `ai14all-iconset-`, `ai14all-signing-` → `phingoo-…`.

### 2.3 Temp-file suffix

`.ai-14all.tmp` → `.phingoo.tmp` in `settings-service.ts`, `workspace-persistence-service.ts`, `review-comment-store.ts`, `mcp-port-config.ts` and `skill-version.ts` (`SKILL.md.ai-14all.tmp`). Each file is written and renamed inside one call, and no code looks for leftover temp files by suffix, so no migration is needed.

### 2.4 localStorage keys

Seven keys change prefix from `ai14all.` to `phingoo.`:
`onboarding.tourVersionSeen`, `onboarding.dismissedCoachmarks`, `pluginsAgentClisCollapsed`, `dismissedInstallGap`, `terminalFontSize`, `collapsedWorkspaces`, `expandedProcessWorktrees`.

These hold real user state (font size, tour seen), so they are carried over:

- New module `src/lib/migrate-legacy-storage.ts` exporting one function. For every localStorage key that starts with `ai14all.`, if the matching `phingoo.` key does not exist, copy the value. The old key is left in place, so a downgrade to 2.0.0 still finds its values.
- It runs synchronously at the top of both renderer entries (`src/main.tsx`, `src/dashboard.tsx`), before React renders, so every hook reads the new key on first render.
- It is idempotent and swallows storage errors (a failed copy must not block launch).
- It is the only renderer file that contains the old prefix.

This reverses the inventory's "keep" for these keys. Reason: with the copy in one module, keeping the old prefix in six feature files has no benefit.

### 2.5 Test-only env vars and globals

- `AI14ALL_E2E` and every `AI14ALL_E2E_*` name → `PHINGOO_E2E…`, in app code, tests, e2e helpers and `scripts/hero/record.ts`. No fallback: these are set only by this repo's own tests and scripts.
- Globals: `__AI14ALL_E2E_HOOKS__`, `__AI14ALL_E2E_INSTALL_CALLS__`, `__AI14ALL_E2E_OPEN_EXTERNAL_CALLS__`, `__ai14allSuppressOnboarding`, `__ai14allE2eTerminalDebug`, `__ai14allTerminalRegistry` → same names with `PHINGOO` / `phingoo`.
- Test-harness names `AI14ALL_TEST_LOG`, `AI14ALL_TEST_RUN_TMPDIR`, `AI14ALL_TEST_RUN_PREVIOUS_TMPDIR`, `__AI14ALL_DEBUG` → `PHINGOO_…`.
- `AI14ALL_PTY_CAPTURE_DIR` (dev builds only, `services/terminals/pty-capture-tee.ts`) → read through `readEnv("PTY_CAPTURE_DIR")`, so the new name works and the old one still does. Add `PTY_CAPTURE_DIR` to `PhingooEnvName`.
- Tests that set `AI14ALL_USER_DATA_PATH`, `AI14ALL_WORKSPACE_STATE_PATH`, `AI14ALL_GIT_PATH`, `AI14ALL_DEBUG`, `AI14ALL_WHISPER_STATE_ROOT` and the other `readEnv` names (75 test files) switch to the `PHINGOO_` name. Only `tests/unit/shared/env/read-env.test.ts` and tests of legacy files keep the old names, because they test the fallback.

### 2.6 Project skill

`.claude/skills/ai-14all-ux-design/` → `.claude/skills/phingoo-ux-design/`, with the name, description, body and evals updated to say Phingoo. It is a development skill for this repo, not a bundled one, so the bundled-skill version rule does not apply; bump its version anyway if it has one. `pnpm exec shakespii lint` on the folder must pass.

### 2.7 Text and docs

- User-facing leftover: `src/features/insights/memory/components/MemoryTerminalTable.tsx:133` "what ai-14all holds per session" → "what Phingoo holds per session".
- Code comments that use the old name for the product (for example `SessionChipBar.tsx:20`, `PluginsPanelDialog.tsx:105`) → Phingoo.
- `shared/constants/brand.ts`: remove the "still on the legacy name" comment.
- `AGENTS.md`: the product line and any `window.ai14all` reference say Phingoo. The legacy env fallback paragraph stays.
- Living runbooks say Phingoo and use the current artifact names (`phingoo-<ver>-…`, checked against `electron-builder.yml`): `docs/mac-distribution.md`, `docs/signing-runbook.md`, `docs/windows-distribution.md`, `docs/windows-known-issues.md`, `docs/showcase-recording-hygiene.md`, and the titles of `docs/shared/architecture_decisions.md` and `docs/shared/high_level_plan.md`.
- `docs/shared/2026-12-05-phingoo-rename-inventory.md` gets one line at the top saying the internal names and localStorage keys were renamed by this spec.
- `tests/e2e/fixtures/update-manifest-current.yml` and `update-manifest-newer.yml`: nothing in the repo loads them (checked with `git grep`), so delete them.

## 3. Guard

A source-scan test, built like `tests/unit/models/retired-provider-scan.test.ts` (share its file walker instead of copying it):

- Scans `electron`, `services`, `shared`, `src`, `assets`, `scripts` for `/ai-?_?14all/i` in file names and contents.
- Expects the hits to equal an explicit list: the §1 legacy files, the §2.4 module, and the step 4 and step 5 files named under Non-goals. Each entry carries a short reason.
- When steps 4 and 5 land, they shrink the list.

## 4. Compatibility

| Case | Result |
|---|---|
| Upgrade from 2.0.0 | Same data folder; localStorage values copied to the new keys on first launch; nothing else persisted is renamed. |
| Upgrade from ai-14all 1.x | The legacy migration is unchanged, then the same as above. |
| Downgrade to 2.0.0 | Old localStorage keys are still there with the values from before the upgrade. Changes made after the upgrade (for example a new font size) are not seen by 2.0.0. |
| Agent configs, terminals, env overrides | Unchanged; all legacy reads stay. |
| A user's own `AI14ALL_E2E=1` | No longer honoured. It was never documented and only unlocks test hooks. |

## 5. Build order

Each slice leaves `pnpm typecheck`, `pnpm lint` and `pnpm test` green.

1. Guard test with the legacy list, failing (TDD), plus the localStorage migration module with its unit tests.
2. localStorage keys (§2.4) and the migration call in both entries.
3. Renderer bridge (§2.1). Largest slice; mechanical.
4. Class, constant and file names, temp suffix (§2.2, §2.3).
5. Test env vars and globals (§2.5), then the full e2e suite.
6. Project skill, text and docs (§2.6, §2.7). Guard passes.

## 6. Tests

- Migration module: copies each old key; does not overwrite an existing new key; leaves old keys; second run changes nothing; a throwing `localStorage` does not throw out of the function.
- e2e: one test that seeds `ai14all.terminalFontSize` and `ai14all.onboarding.tourVersionSeen` before launch and checks the app starts with that font size and without the tour.
- The source-scan guard (§3).
- Existing suites, renamed, all pass: `pnpm test`, full `pnpm test:e2e`, `pnpm lint`, `pnpm typecheck`, format check.

## 7. Changelog

One line under `## [Unreleased]`, in a `### Changed` section: internal names now use Phingoo; no user-visible change; interface preferences carry over.

## Decision from the operator (2026-12-11)

localStorage: the seven keys are copied to `phingoo.*` as in §2.4; the old keys stay in place.
