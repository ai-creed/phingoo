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
- The local folder name and the `~/Dev/ai-14all` path in comments that describe the operator's machine (`services/usage/worktree-map.ts:35`). The guard allows that one line and nothing else in the file (§3).

## 1. What stays on the old name (the legacy list)

These read or name things that exist outside this version of the app. They keep the old name, unchanged in behaviour. This table explains why each one stays; the exact list the guard enforces is in §3.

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
| `README.md`, `CLA.md` | "Formerly ai-14all". Repo-root files, outside the guard's scan (§3). |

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

- New module `src/lib/migrate-legacy-storage.ts` exporting one function. For every localStorage key that starts with `ai14all.`, if the matching `phingoo.` key does not exist, copy the value. The old key is left in place and never written or removed, so a downgrade to 2.0.0 still finds its values.
- The copy happens once per profile. After all copies succeed the function writes a marker, `phingoo.legacyStorageMigrated` = `"1"`. When the marker is present the function returns without reading anything else. A profile with no old keys (a fresh install) gets the marker on its first launch too.
- Why the marker: the app removes a key to mean "reset". `resetHints` calls `clearDismissedCoachmarks`, which removes the dismissed-coachmarks key (`use-onboarding.ts:155`, `onboarding-storage.ts:44`). Without the marker, the next launch would see the new key missing, copy the old dismissed list back, and undo the reset. With the marker, a removed `phingoo.` key stays removed. This is the only `removeItem` on these keys today; the marker also covers any added later.
- It runs synchronously at the top of both renderer entries (`src/main.tsx`, `src/dashboard.tsx`), before React renders, so every hook reads the new key on first render. Both entries share one localStorage, so whichever runs first does the copy and the other sees the marker.
- It swallows storage errors (a failed copy must not block launch). If any copy or the marker write throws, the marker is not written and the next launch tries again; because a retry only fills keys that are absent, it cannot overwrite a value.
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

- Scans `electron`, `services`, `shared`, `src`, `assets`, `scripts` for `/ai-?_?14all/i` in file names and contents. Nothing else is scanned: `tests`, `docs`, `.github`, `.claude` and repo-root files (`README.md`, `CLA.md`, `AGENTS.md`, `CHANGELOG.md`, `vitest.integration.config.ts`) are outside it, so they are not in the list below.
- Expects the set of files with a hit to equal the list below, exactly: a hit in an unlisted file fails, and a listed file with no hit fails (so the list cannot go stale). No file name may match.
- Each entry carries a short reason. An entry may also carry a line pattern; then every matching line in that file must match the pattern.
- When steps 4 and 5 land, they remove their entries.

The list (checked against the current tree, 2026-12-11):

| Entry | Reason | Line pattern |
|---|---|---|
| `services/platform/legacy-migration/legacy-app-probe.ts`, `legacy-data-migration.ts`, `migration-marker.ts`, `post-migration-cleanup.ts`, `set-aside-notices.ts` | §1: ai-14all data migration | none |
| `shared/contracts/agent-surface.ts` | §1: `LEGACY_MCP_SERVER_NAME` | none |
| `shared/contracts/terminal-env.ts` | §1: `LEGACY_TERMINAL_SESSION_ENV_VAR` | none |
| `shared/env/read-env.ts` | §1: `AI14ALL_` fallback | none |
| `services/git/git-service.ts` | §1: old `ai14all.repoId` git config key | none |
| `services/review/agent-skill-installer/skill-asset.ts`, `claude-provider.ts`, `codex-provider.ts` | §1: old skill ids and label | none |
| `src/features/review/components/IncompleteInstallBanner.tsx`, `AgentInstallModal.tsx` | §1: text that explains the rename | none |
| `electron/main/e2e-user-data.ts`, `scripts/dump-attention-log.mjs` | §1: comments that document the env fallback | none |
| `src/lib/migrate-legacy-storage.ts` | §2.4: reads the old keys | none |
| `services/plugins/samantha/samantha-connector-client.ts`, `samantha-driver.ts`, `command-types.ts`, `observe-types.ts` | Non-goal, step 5: Samantha connector contract and its comments | none |
| `scripts/ci/update-ai-creed-downloads.mjs` | Non-goal, step 4: names the website's `ai14all-downloads.ts` | none |
| `services/usage/worktree-map.ts` | Non-goal: comment about the operator's `~/Dev/ai-14all` folder | `~/Dev/ai-14all` |

If the implementation finds a file that has to keep the old name and is not listed here, that is a change to this spec, not a silent addition to the list.

## 4. Compatibility

| Case | Result |
|---|---|
| Upgrade from 2.0.0 | Same data folder; localStorage values copied to the new keys on first launch, once; nothing else persisted is renamed. |
| Reset hints after the upgrade, then restart | The hints stay reset. The old dismissed list is not copied again (§2.4 marker). |
| Upgrade from ai-14all 1.x | The legacy migration is unchanged, then the same as above. |
| Downgrade to 2.0.0 | Old localStorage keys are still there with the values from before the upgrade. Changes made after the upgrade (for example a new font size) are not seen by 2.0.0. |
| Downgrade to 2.0.0, then upgrade again | The new keys keep the values from the first upgrade. Changes made while on 2.0.0 are not copied, because the copy runs once. |
| Agent configs, terminals, env overrides | Unchanged; all legacy reads stay. |
| A user's own `AI14ALL_E2E=1` | No longer honoured. It was never documented and only unlocks test hooks. |

## 5. Build order

Each slice is committed with `pnpm typecheck`, `pnpm lint` and `pnpm test` green. No commit contains a failing test.

1. The localStorage migration module with its unit tests (TDD within the slice). Nothing calls it yet.
2. localStorage keys (§2.4) and the migration call in both entries.
3. Renderer bridge (§2.1). Largest slice; mechanical.
4. Class, constant and file names, temp suffix (§2.2, §2.3).
5. Test env vars and globals (§2.5), then the full e2e suite.
6. Project skill, text and docs (§2.6, §2.7), and the guard (§3). The guard test is written first in this slice and run once to see it fail on the leftovers this slice still has to rename; the slice is committed only when it passes with the §3 list unchanged.

The guard cannot go in earlier: `pnpm test` runs it, and it can only pass once every rename is done. Slices 2–5 instead check their own area with a `git grep` for the names that slice renames.

## 6. Tests

- Migration module: copies each old key; does not overwrite an existing new key; leaves old keys; writes the marker; with the marker present it copies nothing, even when a new key is missing; with no old keys it still writes the marker; a throwing `localStorage` does not throw out of the function and leaves no marker, and the next run completes the copy.
- Reset regression (unit, using the real `clearDismissedCoachmarks` and `readDismissedCoachmarks`): seed `ai14all.onboarding.dismissedCoachmarks`, run the migration, clear the hints, run the migration again as the next launch would; the dismissed list reads empty and the old key still holds its original value.
- e2e: one test that seeds `ai14all.terminalFontSize`, `ai14all.onboarding.tourVersionSeen` and `ai14all.onboarding.dismissedCoachmarks` before launch and checks the app starts with that font size and without the tour; then resets hints, relaunches on the same profile, and checks `phingoo.onboarding.dismissedCoachmarks` is still absent.
- The source-scan guard (§3).
- Existing suites, renamed, all pass: `pnpm test`, full `pnpm test:e2e`, `pnpm lint`, `pnpm typecheck`, format check.

## 7. Changelog

One line under `## [Unreleased]`, in a `### Changed` section: internal names now use Phingoo; no user-visible change; interface preferences carry over.

## Decision from the operator (2026-12-11)

localStorage: the seven keys are copied to `phingoo.*` as in §2.4; the old keys stay in place.

## Revisions

- 2026-12-11, spec review round 1: the copy runs once, behind a marker, so a reset is not undone on the next launch (§2.4, §4, §6); the guard's list is written out in full, including the `worktree-map.ts` line and without the repo-root files it never scans (§1, §3); the guard moves to slice 6 so every slice can be committed green (§5).
- 2026-12-11, code review round 1: the §3 "line pattern" is enforced more strictly than written there. The `worktree-map.ts` entry carries an exact list of the old-name uses the file may hold (one, `~/Dev/ai-14all`), so a second line with that path, or another old name on the same line, fails the guard.
- 2026-12-11, code review round 2: that entry is also bound to the comment. The guard checks the exact text of the comment line, and that the file with its comments removed holds no old name, so moving the path into a string or template literal fails.
- 2026-12-11, code review round 3: comments are found from the parsed TypeScript syntax tree and cut out of the source text; nothing else is removed. Type-only syntax therefore stays, and the path moved into a type (for example a template literal type) fails as well.
- 2026-12-11, found during implementation, two statements above are wrong and the code follows the corrections here:
  - §2.3 says no code looks for leftover temp files by suffix. `removeInstalledSkill` (`services/review/agent-skill-installer/skill-version.ts`) does: it removes a leftover install temp file by name. It now removes both `SKILL.md.phingoo.tmp` and the pre-rename `SKILL.md.ai-14all.tmp`; the old name is held in `skill-asset.ts`, already on the §3 list.
  - §6's e2e says seeding `ai14all.terminalFontSize` makes the app start with that font size. It does not: the font size comes from `settings.json`, and the path that would push the old localStorage value into settings never runs, because the main process creates the settings file before the preload reads `initialFirstRun`. That is how the app behaves today, before this change, and it is left as is. The e2e seeds the font size in `settings.json` with the old key beside it, and checks that the key is copied, the terminal renders at the saved size, and the tour stays hidden.
