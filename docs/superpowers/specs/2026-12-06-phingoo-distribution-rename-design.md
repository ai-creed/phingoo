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

- **Move the data folder in place on first launch (chosen).** Same-directory renames are atomic, nothing named 14all is left, no duplicate data. Staged through `Phingoo.migrating` so every interruption point is recoverable.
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

**2. Data migration** — a new main-process module (e.g. `electron/main/migrate-legacy-data.ts`, logic in a testable service with injected fs and process probe), run synchronously right after `app.setName` and the `AI14ALL_USER_DATA_PATH`/`PHINGOO_USER_DATA_PATH` override, before anything reads userData or logs and before any window opens. The migration is a staged transaction: every step is either one atomic same-directory `rename` or idempotent, the state on disk alone says where to resume, and the app never opens a window while migration is unfinished.

*Guards*
- **Packaged builds only (operator decision):** skip entirely when `app.isPackaged` is false. Dev builds (`pnpm dev`) use the `Phingoo` folder as-is and never write the completion marker; whatever a dev build leaves there is handled by the conflict rule below when the packaged build first runs.
- **Skip entirely** when a userData override env var is set.
- **One migrator at a time:** the app takes no single-instance lock, so the migration takes its own: exclusive-create `<appData>/Phingoo.migration.lock` (holding the pid). If it exists and that pid is alive, quit silently (another Phingoo is starting); if the pid is dead, remove the stale lock and take it. Release it when migration ends.

*Names*
- `old = <appData>/ai-14all`, `new = <appData>/Phingoo`, `staging = <appData>/Phingoo.migrating` (rule 3) or `<appData>/Phingoo.migrating-inner` (rule 4), all from `app.getPath("appData")`. The staging folder's name records where the data came from, so nothing is ever written into the user's tree to remember it, and a resumed run records the same marker `from` as an uninterrupted one. All of them are siblings in one directory, so every move is a same-filesystem `rename` (if `old` is a symlink, the link itself is moved). **There is no copy fallback**: a rename failure is treated as a failure (below), never as a reason to copy, so no partial copy can exist.
- *Disposable* (for a folder) = every top-level entry is on a fixed allowlist of Chromium-created names that hold no user data (e.g. `Cache`, `Code Cache`, `GPUCache`, `DawnCache`, `Crashpad`, `Preferences`; the builder confirms the exact list by launching a fresh packaged build on macOS and Windows and lists it in code with that evidence). An empty or missing folder is disposable.
- *Has user data* = not disposable. Any entry not on the allowlist counts as user data, including ones this spec does not name (`insights/insights.db` from `insights-worker.ts:119`, the usage ledger from `usage-worker.ts:46`, `logs/`, files from future features). Unknown means keep.
- **Deletion rule:** the migration deletes a folder only when it is disposable, and only by deleting its allowlisted entries and then the empty folder (`rmdir`, which fails rather than removes anything unexpected). It never recursively deletes a folder that has user data; such a folder is set aside or left in place.
- *Migrated* = `new/phingoo/legacy-migration.json` exists (the completion marker: `{ from: "ai-14all" | "phingoo-inner" | null, completedAt, noticesShown: [...] }`, written atomically via temp file + rename).

*Decision at each launch* — evaluate in order, first match wins, re-reading the disk each time:
1. **`staging` exists** (either name) → an earlier run was interrupted after its first move. Resume at step B with `from` taken from the staging name (`Phingoo.migrating` → `ai-14all`, `Phingoo.migrating-inner` → `phingoo-inner`). `staging` is authoritative: it only ever comes from one atomic rename. If both names exist, fail closed (below) without touching either. (`old` may also exist again if ai-14all was opened meanwhile; it is handled by the stray-old rule after publish.)
2. **`new` is migrated** → done. Run step E (pending notices) and the stray-old rule.
3. **`old` has user data** → migrate from `old`:
   - If ai-14all is running, do not touch anything: dialog "Quit ai-14all, then open Phingoo again", quit. Detection method is the builder's call (e.g. process list by bundle id / executable name); it must not false-positive on Phingoo itself.
   - **Conflict:** if `new` has user data (a dev build ran first, or any other unmarked Phingoo data), it is never merged and never deleted: rename it to `<appData>/Phingoo-before-migration-<yyyyMMdd-HHmmss>`. The user's ai-14all data wins because it is the data they have been using; the set-aside folder is kept and named in a notice (step E). If `new` is disposable, delete it under the deletion rule.
   - Step A: `rename(old, staging)`, then B–E.
4. **`new` exists with an inner `ai-14all/`** (unmarked) → inner-only migration: Step A is `rename(new, <appData>/Phingoo.migrating-inner)`, then B–E. Same path as rule 3, so it gets the same pairing cleanup and crash recovery.
5. **Otherwise** (fresh install, or Phingoo-only data with no legacy source) → write the marker with `from: null` (creating `new/phingoo/` if needed). This claims the folder: a later-appearing `ai-14all` folder is then a stray, never a migration source that could displace this data. If `old` exists here it is disposable (one with user data matched rule 3); delete it under the deletion rule. Then run step E.

*Steps* (each step is idempotent; resume from rule 1 re-runs B–E from the top)
- **B. Inner folder:** in `staging`, if `ai-14all/` exists: if `phingoo/` also exists, rename it to `staging/phingoo-before-migration-<ts>/` — a sibling of `phingoo/`, so after publish it is `<new>/phingoo-before-migration-<ts>/` (kept, found and noticed by step E); then rename `ai-14all/` → `phingoo/`. If only `phingoo/` exists, B is already done. Change the three code paths (`index.ts:276`, `index.ts:669`, installer `index.ts:180,185`) to `phingoo`.
- **C. Encrypted pairing data:** delete `staging/phingoo/xbp/identity.enc`, `paired-device.enc`, `push-token.enc` (missing is fine). Keep `audit.jsonl`. `push-wake-state.json` is tied to the old pairing — builder to confirm whether it must also go for re-pairing to work cleanly. **Deletion boundary:** these files are deleted only inside `staging`, which only ever holds legacy data — the app never runs on `staging`, so no new pairing can exist there. After publish, the marker exists and step C never runs again, so a pairing made after migration is never touched.
- **D. Publish:** if `new` exists now (Chromium recreated it, or a crash happened after the conflict check): set it aside if it has user data, delete it under the deletion rule if disposable. Then write the marker into `staging/phingoo/` and `rename(staging, new)`.
- **E. After publish** (best effort, never blocks startup):
  - **Set-aside folders record themselves.** Every set-aside is a single atomic rename to a name with a fixed pattern — outer: `<appData>/Phingoo-before-migration-*` (rule 3, step D); inner: `<new>/phingoo-before-migration-*` (step B, published with `staging`), so the folder's own name is the durable record; nothing has to be written before or after the rename, and a crash at any point cannot lose it.
  - **Notice (runs on every packaged launch, rules 1–5):** scan both locations for those patterns; for each folder not yet in the marker's `noticesShown`, show: "Phingoo loaded your ai-14all data. The Phingoo data that was here before is kept in <path>." Then add it to `noticesShown` (atomic marker rewrite). A crash between showing and recording shows the notice again next launch — at-least-once, never zero.
  - **Logs folder:** move the `ai-14all` logs folder to `Phingoo` the same way; on failure leave it and continue — logs are disposable.
  - **Cache:** code-nav cache path becomes `~/.cache/phingoo/code-nav`; delete `~/.cache/ai-14all` best effort, no move.

*Failure (fail closed).* Any error in A–D other than an expected "already gone" (`ENOENT` on a delete) stops startup: dialog naming the folder that now holds the data (`ai-14all` before A, the staging folder after) and "Close any program using it and open Phingoo again", then quit. The window is never created on an unfinished migration, so Phingoo never opens empty or partial while the data sits elsewhere. The dialog must work before `ready` (`dialog.showErrorBox`, or defer the dialog to `whenReady` while keeping window creation blocked). Nothing is ever deleted on the failure path.

*Interruption points* (crash, power loss or kill at any moment):

| Interrupted | Disk state | Next launch |
| --- | --- | --- |
| Before or during A, or after setting `new` aside | `old` (or `new`) intact; maybe a set-aside folder | Rule 3/4 again; set-aside folder found and noticed after publish |
| After A, during B | `staging` with `ai-14all/` and/or `phingoo/` | Rule 1; B continues from whichever rename is left |
| During C | `staging`, some `.enc` gone | Rule 1; C deletes the rest |
| During D, before publish | `staging` with or without marker | Rule 1; marker rewritten, then published |
| After publish, before or during E | `new` migrated; set-aside folders on disk | Rule 2; step E finds every unnoticed set-aside folder and shows the notice |

- **Stray old folder** (`new` migrated and `old` exists, e.g. the user opened the still-installed ai-14all.app): skip while ai-14all is running. If `old` is disposable, delete it under the deletion rule. If it has user data, never delete it: log a warning and show a one-time notice "An ai-14all data folder at <path> was created after the move to Phingoo; Phingoo does not read it", recorded in `noticesShown`. My call.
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

- Unit tests (TDD) for the migration service, one per decision rule and step: fresh install writes the `from: null` marker; normal move; `new` pre-created by Chromium only (allowlisted entries deleted, migration proceeds); **data without markers**: `old` holding only `insights/insights.db` and the usage ledger is migrated, and `new` holding only those is set aside, never deleted; a folder with one unknown file plus Chromium entries is never deleted and `rmdir` failure leaves it intact; **dev-then-packaged** (`new` holds dev-created `settings.json`/`workspace-state.json`, `old` populated → `new` set aside intact, `old` data published, notice once); **both populated** with a pre-existing populated `Phingoo` (same outcome); inner-only migration; inner `phingoo/` and `ai-14all/` both present (`ai-14all/` becomes `<new>/phingoo/`, the old `phingoo/` is at `<new>/phingoo-before-migration-<ts>/` with contents intact, and its notice names that path); ai-14all running → nothing moved; rename failure → fail closed, `old` intact, no window; lock held by a live pid → quit, stale lock → taken; stray old folder disposable and with user data; override env and non-packaged skip.
- **Interruption tests:** with a fault-injecting fs that throws after operation *k*, run the migration once for every *k* across A–D, then run it again with a working fs. For every *k*: the final tree equals the uninterrupted result, every non-pairing source file is present with its original content, and no window would have opened after the failed run. Run this matrix for the plain move, the outer conflict case (including a populated `new` that appears just before D), and the inner conflict case (staging holds both `ai-14all/` and `phingoo/`): for every *k*, every set-aside folder exists after the rerun and its notice is shown on that launch or the next one (a crash after publish but before E included). For the inner case, also restart once more after the notice was recorded and assert it is not shown again and the folder is still at `<new>/phingoo-before-migration-<ts>/`.
- **Re-pair tests:** migrate → `.enc` files gone, `audit.jsonl` kept; then write new `.enc` files into `new/phingoo/xbp` (simulated re-pair) and run again → new pairing files untouched. Same with an interruption during C, then resume, then re-pair, then relaunch.
- Unit tests for the env helper and the repo-id migration.
- E2E: launch with a seeded `ai-14all` userData (through a test-only seam, active only when `AI14ALL_E2E=1`, that both points `appData` at a temp folder and lifts the packaged-only guard) and assert the workspace list survives and the window title is Phingoo; relaunch and assert the workspace list is still there and no `ai-14all` folder exists. A second case seeds both a populated `ai-14all` and a populated `Phingoo` folder and asserts the ai-14all workspaces load and the set-aside folder exists. Existing e2e suite stays green.
- Manual once: on this Mac, quit ai-14all, launch a packaged Phingoo build, confirm data, re-pair the phone.

## Left to the builder

- Exact module names and file layout within the AGENTS.md rules (tasks of at most 3 files).
- How to detect a running ai-14all.
- Which Chromium files appear in a fresh userData folder before migration runs (they are deleted, never merged).
- Whether `push-wake-state.json` needs deleting.
- The test-only seam that lets e2e point `appData` at a temp folder.
