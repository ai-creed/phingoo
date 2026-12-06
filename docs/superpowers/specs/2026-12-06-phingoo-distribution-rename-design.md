# Phingoo distribution rename — design

Date: 2026-12-06 · Status: draft for approval (builder check done) · Follows: `docs/shared/2026-12-05-phingoo-rename-inventory.md` (step 3 "Distribution"), after the brand pass and the agent-surface rename (both merged).

## Intent

The product is now Phingoo. Everything a user can see listed — the app in Finder/Dock/menu bar, the installer files, the data folders on disk, the env settings, the GitHub repo and the download page — should say Phingoo, not ai-14all. The one thing that must not be lost is the user's data.

Success: a user with an existing ai-14all install downloads the Phingoo build, opens it, and finds their workspaces, sessions, settings, review comments and plugin config exactly as before, with no `ai-14all` folder left in Application Support. Their phone needs pairing again once (accepted, see below).

## Decisions from the operator

- **Every listed name becomes Phingoo.** No `ai-14all` app name, folder or installer name left behind.
- **Data migration is the must-have.** If scope has to be cut, the data move is what stays.
- **Auto-update continuity does not matter.** Users may install the Phingoo build by hand; an old build is not required to update itself into Phingoo.
- **Only packaged builds migrate data.** Dev builds never move the operator's real data.
- **Encrypted pairing data is dropped, not carried over.** Only two people use the phone app; they re-pair once.

## Goals

1. App name, bundle name, menu/Dock name, window/installer artifact names: `Phingoo` / `phingoo-*`.
2. Data folders move to Phingoo names on first launch, with nothing lost except the encrypted pairing files.
3. Env settings get `PHINGOO_*` names.
4. Repo identity key written into users' git config becomes `phingoo.repoId` without losing per-repo state.
5. Release pipeline, GitHub repo and download page point at `phingoo`.

## Non-goals

- Updating an installed ai-14all build into Phingoo automatically.
- Renaming internal code identifiers users never see: `window.ai14all`, `Ai14AllDesktopApi`, `ai14all-mcp-server.ts`, `Ai14allMcpServer`, localStorage keys `ai14all.*`, atomic-write suffix `.ai-14all.tmp`, test-only `AI14ALL_E2E*` env flags.
- Samantha connector id/label and `/connectors/ai-14all/*` paths — needs a coordinated change on the Samantha side; separate work.
- `docs/shared/XBP-PROTOCOL.md` — owned by ai-xavier; raise there.
- Historical specs, plans and CHANGELOG entries.
- New icon artwork (operator task); only the file names change here.

## Anti-goals

- Any path where a user opens Phingoo and sees an empty app while their old data still sits in `ai-14all`.
- A half-moved data folder.
- Moving the data folder out from under a running ai-14all.

## Constraints and facts found

- `app.setName("ai-14all")` at `electron/main/index.ts:117` drives the userData folder (`~/Library/Application Support/<name>`, `%APPDATA%\<name>`, `~/.config/<name>`), the logs folder (`~/Library/Logs/<name>` via `app.getPath("logs")`), and the macOS Keychain entry used by `safeStorage`.
- **Verified 2026-12-06:** after `app.setName(X)`, `safeStorage` uses Keychain service `X Safe Storage`, account `X Key`. So renaming the app makes data encrypted under `ai-14all Safe Storage` unreadable. Affected files (all in `<userData>/ai-14all/xbp/`): `identity.enc`, `paired-device.enc`, `push-token.enc`. On Windows the key lives in `<userData>/Local State` and moves with the folder.
- userData has a nested `ai-14all/` folder used by the review comment store (`index.ts:276`), XBP (`index.ts:669`) and the agent-skill installer (`cli-overrides.json`, `install-attempts.json` at `services/review/agent-skill-installer/index.ts:180,185`).
- Code-nav cache is `~/.cache/ai-14all/code-nav` (`electron/main/ipc.ts:938`); it is rebuildable.
- `AI14ALL_USER_DATA_PATH` overrides userData (used by e2e).
- The app does not take a single-instance lock.
- Bundle ID `dev.ai14all.desktop` (`electron-builder.yml:1`). Changing it makes macOS/Windows treat Phingoo as a different app.
- Release pipeline names: `electron-builder.yml` (`productName`, `publish.repo`, icon path, NSIS `artifactName` uses `${name}` = package.json name), `shared/update/manifest.ts:23` and `shared/update/rewrite-manifest.ts:3` (GitHub download prefix), `.github/workflows/release.yml` (manifest grep, website paths, commit message, `assert-universal-slices.mjs … ai-14all`), `release-windows.yml` / `build-windows.yml` artifact names, `scripts/ci/assert-universal-slices.mjs:234`, `scripts/ci/ensure-ai-creed-universal-download.mjs`, `scripts/release-stable.mjs:89`, `scripts/dump-attention-log.mjs`, `scripts/generate-icons.mjs`.
- Website repo `ai-creed/ai-creed` (local `~/Dev/ai-creed`): `public/ai-14all/latest-mac.yml`, `src/content/projects/ai-14all.mdx`.

## Approaches considered

- **Move the data folder in place on first launch (chosen).** Same-disk rename is atomic, nothing named 14all is left, no duplicate data.
- **Copy to the new folder and keep the old one as a backup.** Safer against a bad migration, but leaves an `ai-14all` folder listed, which the operator does not want.
- **Keep reading the old folder under the new app name.** Zero risk, but leaves the old name on disk. Rejected by the operator.

For the encrypted pairing data, carrying the old Keychain key over (decrypt with the old key, re-encrypt with the new) was considered and rejected by the operator in favour of re-pairing.

## Design

Delivered in two parts. Part 1 is app code and can ship before Part 2.

### Part 1 — app rename and data migration

**1. App identity**
- `app.setName("Phingoo")`.
- `electron-builder.yml`: `productName: Phingoo`, `appId: dev.phingoo.desktop` (my call — consistent with "no 14all"; cost is macOS permission prompts again and, on Windows, the old install staying until the user removes it).
- `package.json` `name: phingoo` (installer becomes `phingoo-<ver>-<arch>-Setup.exe`), `homepage` to the Phingoo project page.
- Rename `assets/ai-14all-icon.{icns,png}` and `assets/ai-14all-mark-{dark,light}.png` to `phingoo-*`, and update every reference (`electron-builder.yml`, `electron/main/windows.ts`, `scripts/generate-icons.mjs`, any renderer import).

**2. Data migration** — a new main-process module (e.g. `electron/main/migrate-legacy-data.ts`, logic in a testable service with injected fs), run synchronously right after `app.setName` and the `AI14ALL_USER_DATA_PATH`/`PHINGOO_USER_DATA_PATH` override, before anything reads userData or logs.

- **Packaged builds only (operator decision):** skip entirely when `app.isPackaged` is false. Dev builds (`pnpm dev`) use the `Phingoo` folder as-is and open empty until a packaged Phingoo build has migrated; the installed ai-14all keeps its data untouched.
- **Skip entirely** when a userData override env var is set.
- **Source** `old = <appData>/ai-14all`, **target** `new = <appData>/Phingoo` (from `app.getPath("appData")`).
- **When to migrate:** `old` exists and `new` has no app state. "No app state" = `new` is absent, or contains none of `workspace-state.json`, `settings.json`, `config.toml`, `ai-14all/`, `phingoo/` (Electron may create the folder and a few Chromium files before we look; those must not block migration — builder to confirm which files appear and merge or overwrite them).
- **Old app still running:** if ai-14all is running, do not migrate. Show a dialog "Quit ai-14all, then open Phingoo again" and quit. Detection method is the builder's call (e.g. process list by bundle id / executable name); it must not false-positive on Phingoo itself.
- **Move:** `rename(old, new)`. If `new` exists (Chromium-created, no app state), move its contents aside or delete them first, then rename. If rename fails with `EXDEV` or similar, fall back to recursive copy into `new`, verify, then delete `old`. On any failure before the old folder is deleted, leave `old` untouched so the next launch retries, and log the error.
- **Inner folder:** rename `<new>/ai-14all` to `<new>/phingoo`, and change the three code paths (`index.ts:276`, `index.ts:669`, installer `index.ts:180,185`) to `phingoo`. Also handle a user who already has a `Phingoo` folder with an inner `ai-14all/` (same rename, independent of the outer move).
- **Encrypted pairing data:** delete `<new>/phingoo/xbp/identity.enc`, `paired-device.enc`, `push-token.enc`. Keep `audit.jsonl`. `push-wake-state.json` is tied to the old pairing — builder to confirm whether it must also go for re-pairing to work cleanly.
- **Logs folder:** move `logs` folder from `ai-14all` to `Phingoo` the same way (best effort; on failure, leave it and continue — logs are disposable).
- **Cache:** code-nav cache path becomes `~/.cache/phingoo/code-nav`; delete `~/.cache/ai-14all` best effort, no move.
- **Idempotent:** a second launch with `old` absent does nothing.
- **Old folder reappears after migration** (e.g. the user opens the still-installed ai-14all.app, which recreates `ai-14all`): if `old` has no app state, delete it; if it has app state, leave it and log a warning — never delete real data. My call.
- **Keychain:** the old `ai-14all Safe Storage` item is left in Keychain (deleting it from a differently-signed app may prompt). The CHANGELOG tells users they can delete it in Keychain Access. My call.

**2b. Bundled skill path** — `assets/agent-skills/phingoo-fix-review/SKILL.md` (Preconditions) checks `<userData>/ai-14all/ai-14all/mcp-port` with `ai-14all` per-OS folders. Change to `<userData>/phingoo/mcp-port` under `Phingoo` folders and bump the skill `version` (1.0.0 → 1.0.1); search both skills for any other old-path text. Installed copies refresh through the existing installer upgrade gap; copies not yet refreshed report "Phingoo is not running" until then. Accepted given the user base. My call.

**3. Env settings** — every user-facing `AI14ALL_*` variable gets a `PHINGOO_*` name; the old name is read as a fallback when the new one is unset. One helper (e.g. `readEnv("DEBUG")` in `shared/` or `services/`) instead of per-site fallbacks. Variables: `DEBUG`, `GIT_PATH`, `USER_DATA_PATH`, `WORKSPACE_STATE_PATH`, `WHISPER_POLL_MS`, `WHISPER_STATE_ROOT`, `TERMINAL_BATCH_MS`, `PUSH_WAKE_ENDPOINT`, `FAKE_AGENT_CLIS`, `CORTEX_CACHE_ROOT`, `CODE_NAV_CACHE_ROOT`, `AGENT_ATTENTION_LOG`. User-facing text naming them (e.g. `AgentAttentionBanner.tsx`, AGENTS.md) uses the new name. `AI14ALL_E2E*` and the dev-only `AI14ALL_PTY_CAPTURE_DIR` stay (builder may rename the latter with the same helper).

**4. Git repo ID** — `GitService.readOrCreateRepoId` (`services/git/git-service.ts:201`): read `phingoo.repoId`; if absent, read `ai14all.repoId`, write its value to `phingoo.repoId`, and unset the old key; if both absent, create `phingoo.repoId`. The repo id value must not change.

### Release order

No release is cut between Part 1 and Part 2: Part 1 changes artifact names that the release workflow still expects under the old names. The first Phingoo release is cut only after both parts are on master. My call.

Old builds will find Phingoo releases through GitHub's redirect after the repo rename. This is accepted, not blocked (operator: update continuity does not matter): on macOS the in-place update is expected to fail on the bundle-ID mismatch; on Windows the old app may install Phingoo side by side. Users install Phingoo by hand.

### Part 2 — release pipeline, repo and website

Starts after the operator renames `ai-creed/ai-14all` to `ai-creed/phingoo` on GitHub.

- `electron-builder.yml` `publish.repo: phingoo`.
- `shared/update/manifest.ts` and `rewrite-manifest.ts`: prefix `https://github.com/ai-creed/phingoo/releases/download`.
- `.github/workflows/release.yml`: manifest grep, website paths `public/phingoo/latest-mac.yml` and `src/content/projects/phingoo.mdx`, `sed` patterns for `phingoo-<ver>-*` names, commit message, `assert-universal-slices.mjs … Phingoo` (product file name).
- `release-windows.yml`, `build-windows.yml` artifact names; `scripts/ci/assert-universal-slices.mjs`, `ensure-ai-creed-universal-download.mjs`, `scripts/release-stable.mjs`, `scripts/dump-attention-log.mjs` (logs path `Phingoo`).
- Website repo: rename `public/ai-14all/` → `public/phingoo/`, `projects/ai-14all.mdx` → `projects/phingoo.mdx` with Phingoo copy, and a redirect from `/projects/ai-14all/` to `/projects/phingoo/` (mechanism per the site's framework). Website work is a separate change in that repo.
- Verification: a dry-run (`workflow_dispatch`) release build produces `Phingoo.app`, `phingoo-<ver>-*.dmg/.zip/.exe`, and a manifest whose URLs use the new prefix.

## Verification

- Unit tests (TDD) for the migration service: fresh install (no old), normal move, `new` pre-created by Chromium, inner-folder rename only, copy fallback, failure leaves `old` intact, xbp `.enc` files deleted and others kept, idempotent second run, override env skips.
- Unit tests for the env helper and the repo-id migration.
- E2E: launch with a seeded `ai-14all` userData (through a test-only seam, active only when `AI14ALL_E2E=1`, that both points `appData` at a temp folder and lifts the packaged-only guard) and assert the workspace list survives and the window title is Phingoo. Existing e2e suite stays green.
- Manual once: on this Mac, quit ai-14all, launch a packaged Phingoo build, confirm data, re-pair the phone.

## Left to the builder

- Exact module names and file layout within the AGENTS.md rules (tasks of at most 3 files).
- How to detect a running ai-14all.
- Which Chromium files appear in a fresh userData folder and how to merge them.
- Whether `push-wake-state.json` needs deleting.
- The test-only seam that lets e2e point `appData` at a temp folder.
