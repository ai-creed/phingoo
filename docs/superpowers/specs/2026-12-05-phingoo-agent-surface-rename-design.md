# Phingoo agent-surface rename — design

Date: 2026-12-05 · Status: draft for approval · Owner: ai-14all (desktop app)
Related: `docs/shared/2026-12-05-phingoo-rename-inventory.md` (Tier 3), ai-cortex memory `mem-2026-12-05-product-rebrand-ai-14all-phingoo-1a748a`.

## 1. Intent

The product is renamed from ai-14all to **Phingoo** (desktop and the upcoming mobile app). The UI and README already say Phingoo. What coding agents see still says ai-14all: the MCP tool prefix `mcp__ai-14all__*`, the bundled skills `ai-14all-fix-review` / `ai-14all-session-status`, and the terminal env var `AI14ALL_TERMINAL_SESSION_ID`.

This change moves that agent-facing surface to Phingoo in one release, **before the mobile launch**, while the user base is small, so agents and the brand agree from then on. Existing users must keep working until they choose to switch, and switching must be one click.

## 2. Goals, non-goals, anti-goals

**Goals**
- New installs register and install only Phingoo names: MCP registration `phingoo`, skills `phingoo-fix-review` and `phingoo-session-status`, env var `PHINGOO_TERMINAL_SESSION_ID`.
- Users with the legacy install are detected and nudged (existing banner + modal) to reconnect; one reconnect click removes every legacy artefact and installs the Phingoo ones, per provider (Claude Code, Codex, ezio).
- Until a user reconnects, their legacy setup keeps working unchanged.
- Disconnect (uninstall) removes both legacy and Phingoo artefacts.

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
- Bundled skills are owned in `assets/agent-skills/`; any content change bumps `version` (AGENTS.md); `scripts/ci/skills-qa.mjs` hard-codes the two skill dirs and enforces version discipline against the last release tag.
- The banner shows when any provider has `cliAvailable && !installed`; dismissal is keyed by the sorted gap-provider-id signature (`use-install-gap-dismissal.ts`).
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

Consequence: a legacy user reads `installed: false, legacyInstalled: true` → counts as a gap → banner appears (its signature differs from any previous dismissal because the provider newly joins the gap set).

Detection stays file-based (no CLI calls on list), matching today.

### 5.6 Installer: install (= reconnect)

Per provider, in order:
1. **Legacy cleanup** (always, idempotent, regardless of `legacyInstalled`):
   a. **Registration first.** Claude/Codex: run `mcp remove ai-14all` and ignore its exit status, then **verify absence** with `mcp get ai-14all` — a non-zero exit means absent. Do not match CLI error text. If the legacy registration is still present after the remove, the cleanup failed: report the provider as failed ("Couldn't remove the old ai-14all registration from {Provider}: …") and stop for that provider. ezio: delete `mcpServers["ai-14all"]` from `mcp.json` (no CLI). *(Builder-check call: verify-by-probe instead of parsing errors; the builder confirms each CLI's `mcp get` exit behaviour on the current versions with a unit-level fake plus one manual check, and records it in the provider test.)*
   b. **Then skills**: remove each `LEGACY_SKILL_IDS` dir via `removeInstalledSkill`. Skills go last so a failed registration removal never leaves "no legacy skills, live legacy registration".
   c. **ezio policy keys**: in `mcp.json`, rename every `toolPolicy` key and `hostPrivateTools` entry with prefix `ai-14all__` to `phingoo__` (same tool suffix). If a `phingoo__<tool>` key already exists, keep it and drop the legacy key. Preserves user deny/allow rules instead of silently loosening them. *(Builder-check call.)*
2. **Install Phingoo**: existing `installSkills` with `serverName: "phingoo"` and the renamed bundled skills (version guard unchanged; existing remove-then-add for the registration unchanged).

Ordering rationale: cleanup first so a failure in step 2 leaves "nothing installed" (a visible gap the banner reports) rather than both generations. If cleanup partially fails (e.g. `mcp remove` errors for a reason other than "not registered"), report the provider as failed with the message and do not proceed to step 2 for that provider.

Provider classes take the legacy names as inputs (e.g. `installSkills({ serverName, legacyServerName, skills, legacySkillIds })`) rather than hard-coding — keeps them testable and the names single-sourced.

### 5.7 Installer: uninstall (= disconnect)

Remove both generations: Phingoo + legacy skill dirs, and both registrations (`phingoo`, `ai-14all`). Same "local removal regardless of CLI availability" rule as today. Note: no UI calls `uninstall` today (`use-agent-install-status.ts` exposes it unused), so this is covered by unit tests only.

### 5.8 UI

- **Banner** (`IncompleteInstallBanner`): when every gap provider is `legacyInstalled`, use update wording:
  - one: `⚡ ai-14all is now Phingoo — reconnect {Provider} to update its review and status tools`
  - several: `⚡ ai-14all is now Phingoo — reconnect {n} agents to update`
  - mixed (some legacy, some never connected): keep today's generic wording (`{n} agents aren't connected to Phingoo`).
- **Modal** (`AgentInstallModal`): a legacy row shows an "Update" action/label instead of "Install" and a one-line note ("Uses the old ai-14all name — updating replaces it"). Exact copy is the builder's call within this tone.
- **Review-rail CTA** (`App.tsx` `installCtaVisible`, `ReviewRail.tsx`): today it shows when every provider has `installed === false`. Legacy users would then see a "connect" prompt although their tools still work. Change: hide the connect CTA when any provider is `legacyInstalled` and let the banner carry the update nudge (no new rail copy). *(Builder-check call.)*
- Dismissal logic unchanged.

### 5.9 Docs

- AGENTS.md "Bundled Agent Skills" section: new dir names; note the legacy names and that `ai-skills` copies are stale.
- CHANGELOG entry for the release: rename, one-click reconnect, permissions note — previously approved `mcp__ai-14all__*` tool permissions must be re-approved as `mcp__phingoo__*`.
- In-app: no extra notice beyond banner/modal copy.

## 6. Testing

TDD, per the repo rules (tests mirror source; no new files under `tests/unit/components/`).

Unit
- `skill-asset`: `BUNDLED_SKILL_IDS` are the Phingoo ids; bundled loader finds the renamed dirs.
- Providers (`tests/unit/review/{claude,codex,ezio}-provider.test.ts`): install removes legacy skill dirs + legacy registration before installing; legacy `mcp remove` "not registered" is tolerated; a hard legacy-cleanup failure aborts that provider; uninstall removes both generations.
- `agent-skill-installer.test.ts`: `installed`/`legacyInstalled` matrix (none / legacy only / phingoo only / both); install passes `phingoo` + legacy names.
- `terminal-env-injection.test.ts`: both vars injected with the same value.
- MCP server: `serverInfo.name === "phingoo"`; instructions mention `PHINGOO_TERMINAL_SESSION_ID`, not the legacy var.
- Banner: legacy-only (1 and n) wording; mixed falls back to generic.
- Review-rail CTA hidden when any provider is `legacyInstalled`.
- ezio: legacy `toolPolicy`/`hostPrivateTools` keys renamed; existing `phingoo__*` key wins; non-ai-14all keys untouched.
- Claude/Codex: legacy registration still present after remove → provider fails, legacy skills left in place, Phingoo not installed.
- Modal: legacy row renders the update affordance.
- `skills-qa.mjs` test (if present under `tests/unit/scripts/ci/`): new dir list.

E2E (`tests/e2e/agent-skill-install.test.ts`, extend — don't replace)
- Seed a fake provider home with the legacy skill dirs (+ ezio `mcp.json` with `ai-14all`) → banner shows update wording → reconnect → legacy dirs/entry gone, Phingoo dirs/entry present, banner gone.
- Fresh home: install writes only Phingoo artefacts.

Before release: full e2e suite green (project rule), shakespii lint/test on both skill dirs.

## 7. Edge cases

- User reconnects one provider and not another → each provider migrates independently; banner keeps nudging the rest.
- User hand-edited the legacy skill (version bumped locally) → legacy dir is still removed on reconnect (it's a different id; the version guard applies only to the Phingoo dir). Called out in CHANGELOG.
- Phingoo skill already present (e.g. installed by hand) + legacy present → reconnect cleans legacy; version guard decides the Phingoo write as today.
- CLI missing at reconnect → existing fail-fast message; legacy left in place (cleanup happens inside the provider install, after the CLI check) — nothing half-done.
- Old app build installed after downgrade → it sees no `ai-14all-fix-review` → shows its own "not connected" banner; reconnecting there re-creates legacy artefacts. Acceptable; no special handling.
- Agent sessions already running at reconnect keep the old tool set until restarted — standard MCP client behaviour; no handling.

## 8. Decided vs left to the builder

**Decided (user):** full rename incl. registration name (A); migrate on reconnect (1).

**Decided (my calls, stated to the user):** names in §5.1; skills restart at `1.0.0`; dual env-var injection with removal deferred; out-of-scope list in §2; cleanup-before-install ordering; `legacyInstalled` contract field.

**Decided after the builder check (my calls):** verify-by-probe for legacy registration removal, registration-before-skills order (§5.6.1a–b); ezio policy-key migration (§5.6.1c); skill paths stay legacy while prose changes (§5.2); review-rail CTA hidden for legacy users (§5.8); uninstall is unit-tested only (§5.7).

**Left to the builder:** exact banner/modal copy within §5.8's tone; whether the new constants live in `brand.ts` or a new `shared/contracts/agent-surface.ts`; test helper reuse; task split (respecting the ≤3-files-per-task rule).

## 9. Follow-ups (not this change)

- Remove `AI14ALL_TERMINAL_SESSION_ID` injection and the legacy cleanup path in a later release — revisit once no provider reports `legacyInstalled` across the maintainer's own machines and a release cycle has passed.
- Samantha connector id/paths; XBP mentions (ai-xavier); `ai-skills` repo copies (rename or mark superseded).
- Remaining `AI14ALL_*` user-facing overrides (accept both names).
