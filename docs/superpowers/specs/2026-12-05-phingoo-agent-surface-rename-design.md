# Phingoo agent-surface rename — design

Date: 2026-12-05 · Status: draft for approval · Owner: ai-14all (desktop app)
Related: `docs/shared/2026-12-05-phingoo-rename-inventory.md` (Tier 3), ai-cortex memory `mem-2026-12-05-product-rebrand-ai-14all-phingoo-1a748a`.

## 1. Intent

The product is renamed from ai-14all to **Phingoo** (desktop and the upcoming mobile app). The UI and README already say Phingoo. What coding agents see still says ai-14all: the MCP tool prefix `mcp__ai-14all__*`, the bundled skills `ai-14all-fix-review` / `ai-14all-session-status`, and the terminal env var `AI14ALL_TERMINAL_SESSION_ID`.

This change moves that agent-facing surface to Phingoo in one release, **before the mobile launch**, while the user base is small, so agents and the brand agree from then on. Existing users must keep working until they choose to switch, and switching must be one click.

## 2. Goals, non-goals, anti-goals

**Goals**
- New installs register and install only Phingoo names: MCP registration `phingoo`, skills `phingoo-fix-review` and `phingoo-session-status`, env var `PHINGOO_TERMINAL_SESSION_ID`.
- Users with any legacy artefact (legacy only, or legacy alongside Phingoo) are detected and nudged (existing banner + modal) to reconnect, even if they dismissed an earlier install banner; one reconnect click removes every legacy artefact the app installed (the legacy registration and each legacy `SKILL.md`; see §5.6.1b for user files) and installs the Phingoo ones, per provider (Claude Code, Codex, ezio).
- A reconnect that fails at any step leaves a state the banner reports as a gap, never one it reports as connected.
- Until a user reconnects, their legacy setup keeps working unchanged.
- Disconnect (uninstall) removes both legacy and Phingoo artefacts, under the same user-file rule.

**Non-goals (follow-ups, tracked in §9)**
- Samantha connector id/label/paths (`/connectors/ai-14all/*`) — peer contract, needs ai-samantha agreement.
- XBP protocol mentions — owned by ai-xavier.
- Other `AI14ALL_*` env overrides (`AI14ALL_DEBUG`, `AI14ALL_GIT_PATH`, `AI14ALL_USER_DATA_PATH`, test-only `AI14ALL_E2E*`, …).
- Internal code identifiers (`Ai14allMcpServer`, `ai14all-mcp-server.ts`, `window.ai14all`, storage keys) — invisible, stay.
- The upstream copies in the `ai-skills` repo.
- App ID, userData path, productName, menu/Dock name, GitHub repo, update feed.

**Anti-goals (a failure even if it "works")**
- The app changes an agent's config without the user clicking (today's rule: agent configs only change on explicit connect/disconnect).
- An agent sees both tool sets (`mcp__ai-14all__*` and `mcp__phingoo__*`) or both skill generations at once after a reconnect.
- A user who never reconnects loses review-fix or session-status behaviour.

## 3. Constraints (from the code today)

- Connect is user-triggered only: `AgentInstallModal` / `IncompleteInstallBanner` → IPC `agentInstall:install` → `AgentSkillInstaller.install` (`services/review/agent-skill-installer/index.ts`). No install on startup or update.
- The tool prefix is set by the **client-side registration name** (`claude mcp add … <serverName> <url>`, `codex mcp add …`, ezio `mcp.json` key), not by the server. The MCP server is reached by URL; its self-reported `serverInfo.name` is cosmetic. So a legacy registration keeps working against the renamed server.
- "Installed" today = `<provider skills dir>/ai-14all-fix-review/SKILL.md` exists (`REVIEW_SKILL_ID`, `skill-asset.ts`).
- Skill writes go through the version guard (`skill-version.ts`): only new or strictly newer bundled copies overwrite.
- Every provider today writes skills **before** registering (`codex-provider.ts:47-66`; Claude and ezio the same). A registration failure therefore leaves the review skill on disk and the provider reads as `installed`.
- `removeInstalledSkill` (`skill-version.ts:118-132`) deletes only `SKILL.md` and its temp file, and removes the dir only when that leaves it empty; other files (e.g. local `evals/`) survive by design, and existing tests assert it.
- Claude registers with `--scope user` (`claude-provider.ts`).
- Bundled skills are owned in `assets/agent-skills/`; any content change bumps `version` (AGENTS.md); `scripts/ci/skills-qa.mjs` hard-codes the two skill dirs and enforces version discipline against the last release tag.
- The banner shows when any provider has `cliAvailable && !installed`; dismissal is keyed by the sorted gap-provider-id signature (`use-install-gap-dismissal.ts`), persisted in localStorage and cleared only when the signature becomes empty while the app is watching.
- Terminal env is injected in `services/terminals/terminal-service.ts` from `TERMINAL_SESSION_ENV_VAR` (`shared/contracts/terminal-env.ts`); agents echo the value into `register_agent_session`.

## 4. Approaches considered

1. **Migrate on reconnect (chosen).** Legacy installs surface through the existing banner/modal with update wording; one click removes legacy artefacts and installs Phingoo ones. Legacy keeps working until then (server ignores the registration name; both env vars injected). Keeps the "configs only change on click" rule; reuses existing UI.
2. **Silent migration on first launch after update.** Seamless, but breaks the click-only rule and hides failures (missing/slow CLI at startup → half-migrated state nobody sees).
3. **Dual registration for a transition window.** Agents would see duplicate tools and duplicate skills and pick inconsistently. Rejected.

User chose **1** (2026-12-05), after choosing a full rename (registration name included) over wording-only.

## 5. Design

### 5.1 Names

| Surface | Legacy | Phingoo |
|---|---|---|
| MCP registration name (all providers) | `ai-14all` | `phingoo` |
| MCP `serverInfo.name` | `ai-14all` | `phingoo` |
| Review skill id / dir | `ai-14all-fix-review` | `phingoo-fix-review` |
| Session-status skill id / dir | `ai-14all-session-status` | `phingoo-session-status` |
| Terminal env var | `AI14ALL_TERMINAL_SESSION_ID` | `PHINGOO_TERMINAL_SESSION_ID` |

Single source for the new identifiers: extend `shared/constants/brand.ts` (or a sibling `shared/contracts/agent-surface.ts`) with `MCP_SERVER_NAME = "phingoo"` and `LEGACY_MCP_SERVER_NAME = "ai-14all"`; `skill-asset.ts` exports `BUNDLED_SKILL_IDS` (Phingoo) and `LEGACY_SKILL_IDS` (ai-14all); `terminal-env.ts` exports `TERMINAL_SESSION_ENV_VAR` (Phingoo) and `LEGACY_TERMINAL_SESSION_ENV_VAR`.

### 5.2 Bundled skills

- Rename `assets/agent-skills/ai-14all-*` → `assets/agent-skills/phingoo-*` (git mv, evals included).
- Frontmatter `name:` → new id; `version: 1.0.0` (fresh line under the new name).
- Body/description: product **prose** → Phingoo (e.g. "Phingoo is not running"); **filesystem paths stay legacy** because the userData dir does not move (§2): the port-file path `<userData>/ai-14all/ai-14all/mcp-port` and the per-OS userData examples (`~/Library/Application Support/ai-14all/`, …) are kept verbatim. *(Builder-check call.)*
- Other body edits: `$AI14ALL_TERMINAL_SESSION_ID` → `$PHINGOO_TERMINAL_SESSION_ID`; "ai-14all-managed worktree" → "Phingoo-managed worktree"; any `ai-14all` MCP/server wording → `phingoo`. Trigger phrases otherwise unchanged; update `evals/triggers.json` / `evals.json` expectations that quote the old name.
- `scripts/ci/skills-qa.mjs`: dir list → new dirs. A dir absent at the last tag is "new" (no bump check) — existing behaviour; verify it holds.
- Calibration per AGENTS.md: `pnpm exec shakespii lint <dir>` and `pnpm exec shakespii test <dir>` on both new dirs.

### 5.3 MCP server

- `serverInfo.name` → `phingoo`.
- Instructions + tool descriptions: "ai-14all desktop app/UI/session note/restart" → Phingoo; `$AI14ALL_TERMINAL_SESSION_ID` → `$PHINGOO_TERMINAL_SESSION_ID`.
- No behaviour change: tool names, schemas and URL path are unchanged, so legacy registrations keep working.
- `register_agent_session` accepts the same session id regardless of which var the agent read (both carry the same value).

### 5.4 Terminal env

Every app-spawned PTY gets **both** `PHINGOO_TERMINAL_SESSION_ID` and `AI14ALL_TERMINAL_SESSION_ID`, same value. The legacy var is removed in a later release (see §9) — not time-boxed here.

### 5.5 Installer: detection

`ProviderRow` (shared contract `agent-install.ts`) gains `legacyInstalled: boolean`:
- `installed` = Phingoo review skill present (`<skills>/phingoo-fix-review/SKILL.md`).
- `legacyInstalled` = legacy review skill present (`<skills>/ai-14all-fix-review/SKILL.md`).

**Gap rule (changed).** A provider is a gap when `cliAvailable && (!installed || legacyInstalled)`. One shared predicate `isInstallGap(p)` in `use-install-gap-dismissal.ts` backs `hasInstallGap`, `installGapSignature` and the banner's gap list, so they cannot drift. All four detection states:

| `installed` | `legacyInstalled` | Gap? | Kind |
|---|---|---|---|
| false | false | yes | never connected |
| false | true | yes | legacy (update) |
| true | true | yes | legacy (update): both generations present, reconnect cleans legacy |
| true | false | no | connected |

So a provider with both generations is surfaced and actionable, not hidden.

"Installed" stays a skill-file check. That is sound only because §5.6 step 2 registers **before** writing skills and rolls the Phingoo skills back if registration fails, so `phingoo-fix-review/SKILL.md` on disk means registration succeeded (or the user put it there by hand, which today's detection already accepts).

Detection stays file-based (no CLI calls on list), matching today.

### 5.6 Installer: install (= reconnect)

Per provider, in order:
1. **Legacy cleanup** (always, idempotent, regardless of `legacyInstalled`):
   a. **Registration first.** Claude/Codex: run `mcp remove ai-14all` (Claude: `--scope user`, matching how it was added) and ignore its exit status, then **probe** the legacy registration. The probe has three outcomes, and only one lets cleanup continue:
      - `present`: `mcp get ai-14all` exits 0.
      - `absent` (confirmed): `mcp get ai-14all` exits non-zero **and** a control call `mcp list` (Codex: `mcp list --json`) exits 0 and does not list `ai-14all` as a server name. The control call proves the CLI launched and could read its config, so the non-zero `get` means "not registered", not "broken".
      - `indeterminate`: anything else: spawn error (`ENOENT`, `EACCES`), timeout, non-zero control call, unparsable listing.

      Only `absent` proceeds. `present` and `indeterminate` fail closed: report the provider as failed ("Couldn't confirm the old ai-14all registration was removed from {Provider}: …" with the CLI's stderr), leave legacy skills in place, do not install Phingoo. No CLI error text is matched; the listing is parsed only for our own server name (Codex JSON: object keys/`name` fields; Claude text: a line whose first token, before `:`, is `ai-14all`). ezio: delete `mcpServers["ai-14all"]` from `mcp.json` (no CLI); a read/parse/write failure fails closed the same way.
      *(Builder-check call: the builder confirms each CLI's `get`/`list` exit codes and listing shape on the current versions, encodes them in the provider fakes, and records one manual check per CLI in the provider test header. If a CLI's listing proves unreliable, fall back to reading its config file (`~/.claude.json` `mcpServers`, `~/.codex/config.toml` `[mcp_servers.*]`) for the control check. Never fall back to treating a bare non-zero `get` as absence.)*
   b. **Then skills**: remove each `LEGACY_SKILL_IDS` dir via `removeInstalledSkill`. Skills go last so a failed registration removal never leaves "no legacy skills, live legacy registration".
      **Removal contract (decided): same as uninstall today.** The app removes what it wrote (`SKILL.md` and its temp file) and removes the dir only when that leaves it empty; files the user added (e.g. local `evals/`) survive. Agents discover a skill only through `SKILL.md`, and detection keys on it, so a leftover dir holding only user files is neither a loaded skill nor `legacyInstalled`. That satisfies the anti-goal (no agent sees both skill generations). "Removes every legacy artefact" in §2 means every artefact the app installed. Removal errors other than `ENOENT`/`ENOTEMPTY` fail the provider (as today) before step 2. Modal note and CHANGELOG say: "Files you added to the old skill folders are kept."
   c. **ezio policy keys**: in `mcp.json`, rename every `toolPolicy` key and `hostPrivateTools` entry with prefix `ai-14all__` to `phingoo__` (same tool suffix). If a `phingoo__<tool>` key already exists, keep it and drop the legacy key. Preserves user deny/allow rules instead of silently loosening them. *(Builder-check call.)*
2. **Install Phingoo: register first, then skills, with rollback (changed ordering, applies to every install, not only migrations).**
   a. Register `phingoo` (existing remove-then-add; ezio: write `mcpServers["phingoo"]`).
   b. Only if (a) succeeded: write the Phingoo skills through the version guard (unchanged).
   c. **If (a) fails:** remove the Phingoo skill files with `removeInstalledSkill` for every `BUNDLED_SKILL_IDS` entry, **including copies that existed before this install** (hand-installed or from an earlier connect). Then report the provider as failed with the registration error. Result: `installed: false`, so the banner reports a gap and the user can retry. Pre-existing Phingoo skills are removed on purpose: a review skill with no registration is the "looks connected, isn't" state this rule exists to prevent.
   d. **If (b) fails** after (a) succeeded: report failed. The review skill write either did not land (`installed: false`, gap visible) or did land (registration plus skill, a working connection). Either way the banner state is truthful.
   e. If the rollback in (c) itself fails, report both errors in the provider's failure message. This is the one residual case where a skill can outlive a failed registration. It needs two independent failures, and the error is visible in the modal.

Ordering rationale: cleanup first, so a failure in step 2 leaves "nothing installed" (a visible gap the banner reports) rather than both generations. Registration before skills plus rollback means `installed` (skill-file based) is never true after a failed registration. Any cleanup failure, including an `indeterminate` probe, reports the provider as failed and skips step 2 for it.

Provider classes take the legacy names as inputs (e.g. `installSkills({ serverName, legacyServerName, skills, legacySkillIds })`) rather than hard-coding — keeps them testable and the names single-sourced.

### 5.7 Installer: uninstall (= disconnect)

Remove both generations: Phingoo + legacy skill dirs, and both registrations (`phingoo`, `ai-14all`). Same "local removal regardless of CLI availability" rule as today. Note: no UI calls `uninstall` today (`use-agent-install-status.ts` exposes it unused), so this is covered by unit tests only.

### 5.8 UI

- **Banner** (`IncompleteInstallBanner`): the gap list comes from `isInstallGap` (§5.5), so legacy-only and both-present providers are included. When every gap provider is `legacyInstalled`, use update wording:
  - one: `⚡ ai-14all is now Phingoo — reconnect {Provider} to update its review and status tools`
  - several: `⚡ ai-14all is now Phingoo — reconnect {n} agents to update`
  - mixed (some legacy, some never connected): keep today's generic wording (`{n} agents aren't connected to Phingoo`).
- **Modal** (`AgentInstallModal`): a legacy row shows an "Update" action/label instead of "Install" and a one-line note ("Uses the old ai-14all name — updating replaces it"). Exact copy is the builder's call within this tone.
- **Review-rail CTA** (`App.tsx` `installCtaVisible`, `ReviewRail.tsx`): today it shows when every provider has `installed === false`. Legacy users would then see a "connect" prompt although their tools still work. Change: hide the connect CTA when any provider is `legacyInstalled` and let the banner carry the update nudge (no new rail copy). *(Builder-check call.)*
- **Dismissal is migration-aware (changed).** `installGapSignature` encodes each gap provider as `id` (never connected) or `id:legacy` (`legacyInstalled`, with or without Phingoo), sorted and comma-joined, e.g. `claude:legacy,codex`. Consequence: a signature dismissed before this release (bare ids such as `claude`) never equals a signature that contains a legacy token. A user who dismissed the "connect" banner still sees the migration banner once. This holds even when the provider went legacy without the app seeing the gap empty, or when the legacy skill was installed outside the app. Dismissing the migration banner stores the `:legacy` signature and suppresses it as today. Clear-on-complete (`reconcileDismissed`) is unchanged. The storage key is unchanged: old values compare unequal on their own, so no data migration is needed.

### 5.9 Docs

- AGENTS.md "Bundled Agent Skills" section: new dir names; note the legacy names and that `ai-skills` copies are stale.
- CHANGELOG entry for the release: rename, one-click reconnect, permissions note (previously approved `mcp__ai-14all__*` tool permissions must be re-approved as `mcp__phingoo__*`), and the kept-files note (files you added to the old `ai-14all-*` skill folders are kept; the app removes only its own `SKILL.md`).
- In-app: no extra notice beyond banner/modal copy.

## 6. Testing

TDD, per the repo rules (tests mirror source; no new files under `tests/unit/components/`).

Unit
- `skill-asset`: `BUNDLED_SKILL_IDS` are the Phingoo ids; bundled loader finds the renamed dirs.
- Providers (`tests/unit/review/{claude,codex,ezio}-provider.test.ts`): install removes legacy `SKILL.md`s + legacy registration before installing; a non-zero legacy `mcp remove` is tolerated when the probe then confirms `absent`; uninstall removes both generations.
- Probe outcomes, Claude **and** Codex each: `get` 0 → `present` → provider fails, legacy skills kept, Phingoo not installed; `get` non-zero + control `list` 0 without `ai-14all` → `absent` → proceeds; `get` non-zero + control `list` non-zero (malformed config) → `indeterminate` → fails closed; spawn error (`ENOENT`) → `indeterminate` → fails closed; `list` output naming `ai-14all` with `get` non-zero → `present`/fail. ezio: unparsable `mcp.json` → fails closed, legacy skills kept.
- Registration-first + rollback, all three providers: registration add fails after a prior Phingoo `SKILL.md` exists → Phingoo `SKILL.md` removed, provider reported failed, detection reads `installed: false`; registration add fails on a fresh home → no Phingoo `SKILL.md` written; add succeeds and skill write fails → reported failed, registration kept; rollback also fails → both errors in the message. Assert call order (register before any skill write) via the fake.
- Legacy removal contract: legacy dir containing only `SKILL.md` → dir gone; legacy dir with an extra user file (e.g. `evals/x.json`) → `SKILL.md` gone, user file and dir kept, `legacyInstalled` reads false.
- `agent-skill-installer.test.ts`: `installed`/`legacyInstalled` matrix (none / legacy only / phingoo only / both); install passes `phingoo` + legacy names.
- `use-install-gap-dismissal` logic: `isInstallGap` for all four rows of the §5.5 table; signature encodes `id:legacy` for legacy-only and both-present; persisted dismissed `"claude"` + Claude now legacy (`"claude:legacy"`) → banner visible; persisted `"claude:legacy"` + same state → hidden; empty signature still clears the dismissal.
- `terminal-env-injection.test.ts`: both vars injected with the same value.
- MCP server: `serverInfo.name === "phingoo"`; instructions mention `PHINGOO_TERMINAL_SESSION_ID`, not the legacy var.
- Banner: legacy-only (1 and n) wording; both-present provider shows the update wording; mixed falls back to generic.
- Review-rail CTA hidden when any provider is `legacyInstalled`.
- ezio: legacy `toolPolicy`/`hostPrivateTools` keys renamed; existing `phingoo__*` key wins; non-ai-14all keys untouched.
- Modal: legacy row (legacy-only and both-present) renders the update affordance.
- `skills-qa.mjs` test (if present under `tests/unit/scripts/ci/`): new dir list.

E2E (`tests/e2e/agent-skill-install.test.ts`, extend — don't replace)
- Seed a fake provider home with the legacy skill dirs (`SKILL.md` only) (+ ezio `mcp.json` with `ai-14all`) → banner shows update wording → reconnect → legacy `SKILL.md`s and dirs gone, legacy `mcp.json` entry gone, Phingoo dirs/entry present, banner gone.
- Same, with an extra user file in one legacy dir → after reconnect that dir's `SKILL.md` is gone and the user file remains; banner gone.
- Both generations seeded → banner shows update wording → reconnect → legacy gone, Phingoo kept.
- Persisted dismissal `"<provider>"` in localStorage + legacy seed → banner still shows.
- Fresh home: install writes only Phingoo artefacts.

Before release: full e2e suite green (project rule), shakespii lint/test on both skill dirs.

## 7. Edge cases

- User reconnects one provider and not another → each provider migrates independently; banner keeps nudging the rest.
- User hand-edited the legacy skill (version bumped locally) → legacy dir is still removed on reconnect (it's a different id; the version guard applies only to the Phingoo dir). Called out in CHANGELOG.
- Phingoo skill already present (e.g. installed by hand) + legacy present → counts as a legacy gap (§5.5), banner nudges; reconnect cleans legacy; version guard decides the Phingoo write as today. If the Phingoo registration then fails, the pre-existing Phingoo `SKILL.md` is rolled back (§5.6.2c) so the gap stays visible.
- Legacy probe can't be confirmed (CLI crashes, config malformed, permission error) → `indeterminate` → provider fails closed with the CLI's stderr; nothing removed, nothing installed; legacy keeps working; the user fixes the CLI and retries.
- User added files to a legacy skill dir → those files and the dir survive; only `SKILL.md` goes, so no agent loads the legacy skill.
- User dismissed the old "connect" banner before upgrading → migration banner still appears once (`:legacy` signature, §5.8).
- CLI missing at reconnect → existing fail-fast message; legacy left in place (cleanup happens inside the provider install, after the CLI check) — nothing half-done.
- Old app build installed after downgrade → it sees no `ai-14all-fix-review` → shows its own "not connected" banner; reconnecting there re-creates legacy artefacts. Acceptable; no special handling.
- Agent sessions already running at reconnect keep the old tool set until restarted — standard MCP client behaviour; no handling.

## 8. Decided vs left to the builder

**Decided (user):** full rename incl. registration name (A); migrate on reconnect (1).

**Decided (my calls, stated to the user):** names in §5.1; skills restart at `1.0.0`; dual env-var injection with removal deferred; out-of-scope list in §2; cleanup-before-install ordering; `legacyInstalled` contract field.

**Decided after spec review round 1 (my calls):** gap = `!installed || legacyInstalled`, so both-present is surfaced (§5.5); three-state probe with a control `list` call, fail closed on `indeterminate` (§5.6.1a); register-before-skills with Phingoo-skill rollback on registration failure, including pre-existing copies (§5.6.2); legacy skill removal keeps user-added files, consistent with uninstall (§5.6.1b); `:legacy` tokens in the dismissal signature (§5.8).

**Decided after the builder check (my calls):** verify-by-probe for legacy registration removal, registration-before-skills order for legacy cleanup (§5.6.1a–b); ezio policy-key migration (§5.6.1c); skill paths stay legacy while prose changes (§5.2); review-rail CTA hidden for legacy users (§5.8); uninstall is unit-tested only (§5.7).

**Left to the builder:** exact banner/modal copy within §5.8's tone; whether the new constants live in `brand.ts` or a new `shared/contracts/agent-surface.ts`; test helper reuse; task split (respecting the ≤3-files-per-task rule).

## 9. Follow-ups (not this change)

- Remove `AI14ALL_TERMINAL_SESSION_ID` injection and the legacy cleanup path in a later release — revisit once no provider reports `legacyInstalled` across the maintainer's own machines and a release cycle has passed.
- Samantha connector id/paths; XBP mentions (ai-xavier); `ai-skills` repo copies (rename or mark superseded).
- Remaining `AI14ALL_*` user-facing overrides (accept both names).
