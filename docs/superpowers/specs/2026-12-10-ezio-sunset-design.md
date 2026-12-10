# ai-ezio sunset: remove the ezio provider from Phingoo — design

Date: 2026-12-10 · Status: approved (2026-12-10) · Follows: ai-whisper's `2026-12-06-ezio-sunset-design.md` (shipped in ai-whisper v0.20.0).
Canonical copy: `~/.ai-pref-nsync/local-docs/ai-14all/specs/2026-12-10-ezio-sunset-design.md` · Repo mirror: this file.

## Intent

The ai-ezio project is sunset (operator decision, 2026-12-06). ai-whisper 0.20.0 already removed it: `whisper collab mount ezio` and `whisper collab tell ezio` are refused. Phingoo still offers ezio as an agent to launch, as a skill-install target, as a tell target and as a usage source, so those surfaces now lead to an error or to nothing.

This change removes ezio from Phingoo as a provider. Afterwards no screen offers ezio, no code probes for or launches it, and a machine that used ezio before keeps its usage history.

Success: a user who upgrades sees four agents (Claude, Codex, Cursor, Antigravity), their past token and cost totals are unchanged, and nothing in the app errors because of an ezio value saved by an older version.

## Decisions from the operator (2026-12-10)

1. Old data that names ezio stays readable and is shown as "other". No history is deleted.
2. Ezio skill copies and MCP registrations that Phingoo installed earlier under `~/.config/ai-ezio` are left alone. Phingoo does not delete files it no longer manages.
3. This lands before the internal `ai14all` identifier rename and ships with it in 2.0.1.

## Goals

- `ezio` is removed from `AgentProviderId` and `AGENT_PROVIDERS` (`shared/models/agent-provider.ts`), and so from everything derived from them: launcher chips, the empty-slot launcher, provider logo, CLI probes, the plugins panel's agent CLI list, resume-command binaries, launch decisions and telemetry drivers.
- `ezio` is removed from the skill installer's `ProviderIdSchema` (`shared/contracts/agent-install.ts`) and from the install modal.
- `ezio` is removed as a tell target (`shared/contracts/plugins.ts` `collab-tell`, `WorkflowDetail.tsx`, Samantha's `session-instruction-router.ts`).
- Usage history recorded under ezio is kept, shown as provider `other`, and keeps the cost estimate it has today (§3).
- Saved files written by an older version that still hold an ezio value load without error and without losing their other content (§4).
- The usage ledger this version writes is still read correctly by 2.0.0, so a downgrade neither loses nor double-counts usage (§3).
- A terminal in which someone still runs an `ezio` binary is treated like any other unrecognised command: no provider badge, no error (§2).

## Non-goals

- Deleting anything under `~/.config/ai-ezio`, `~/.local/state/hax` or `~/.local/state/ezio`.
- Rewriting dated documents: specs, plans, notes and past `CHANGELOG.md` entries stay as written.
- Changing the ai-ezio or ai-whisper repositories.
- Any change to the other four providers.
- The internal `ai14all` identifier rename (next change).

## Anti-goals

- Keeping `ezio` in the type unions and hiding it at runtime. This is a hard removal, as in ai-whisper.
- A general "retired provider" framework. One small module for one retired name is enough.
- A ledger migration that rewrites or deletes ezio buckets or hax offsets, or any ledger version bump. Both break a downgrade to 2.0.0 (§3).

## Design

### 1. Provider registry and what derives from it

- `shared/models/agent-provider.ts`: drop the ezio entry and union member. Order becomes Claude, Codex, Cursor, Antigravity.
- Delete: `services/review/agent-skill-installer/ezio-provider.ts`, `services/usage/providers/ezio.ts`, `services/usage/hax-source.ts`, and the hax helpers in `services/usage/token-math.ts` (`haxTokens`, `HaxUsageRaw`) if nothing else uses them. The builder confirms by search before deleting.
- Remove the now-unreachable ezio branches:
  - `services/plugins/capability-probe-service.ts`: `readEzioVersion` and its call.
  - `services/review/agent-skill-installer/`: the ezio case in `index.ts` (`PROVIDER_CMD`, `DISPLAY_NAME`, `ezioConfigDir`, provider construction), `"ai-ezio"` in `cli-detection.ts`, `"ezio-mcp-json"` in `registration-probe.ts`, and `legacyPolicyPrefix` plus its check in `legacy-detection.ts`.
  - `src/features/plugins/components/PluginsPanelDialog.tsx`: the ezio install hint and list entry.
  - `src/features/terminals/components/ProviderLogo.tsx`: the ezio mark.
  - `src/features/review/components/AgentInstallModal.tsx`, `src/features/review/hooks/use-agent-install-status.ts`: the ezio id in local type unions.
  - `src/features/workflows/components/WorkflowDetail.tsx`: the ezio tell option.
  - Zod enums that mirror the provider list: `shared/contracts/commands.ts`, `shared/contracts/plugins.ts` (two places), `services/diagnostics/agent-attention-logger.ts`.
- `src/features/insights/widgets/TokenBurnChart.tsx` takes its legend from `AGENT_PROVIDERS.slice(0, 3)` and its chart config (bar colour and tooltip label) from `AGENT_PROVIDERS`. With ezio gone the slice would silently become Claude, Codex, Cursor, and the `other` series would have no `--color-other` and no label. Changes:
  - Add `USAGE_PROVIDER_DISPLAY` to `shared/models/usage.ts`: an ordered list of `{ id: UsageProvider, label, brand }` holding the registry entries in registry order, then `{ id: "other", label: "other", brand: "var(--provider-other)" }` last.
  - Build the chart config from that list and export it as `TOKEN_BURN_CONFIG`, so `other` has an explicit colour and tooltip label.
  - Compute one ordered series list: the entries of `USAGE_PROVIDER_DISPLAY` with a non-zero total in the charted range. Export the function that computes it. The legend and the `<Bar>` elements both use this list, so they cannot disagree.
- `src/features/insights/widgets/WorkspaceTable.tsx` `providerColor` looks up `AGENT_PROVIDERS` and falls back to `--muted-foreground`. Look up `USAGE_PROVIDER_DISPLAY` instead, so `other` has the same colour in the table and the chart.
- Copy: the onboarding tour step (`tour-steps.ts`) reads "Click + to start Claude, Codex, Cursor or Antigravity in the focused terminal. Mount two for a collab." Only Claude and Codex can be mounted into a collab; the sentence stays accurate because mounting is a separate clause.
- Bundled skill `assets/agent-skills/phingoo-session-status/SKILL.md`: remove the three ezio mentions (provider list, the `"ezio"` provider value, the `ezio --continue` resume recipe) and bump `version` to `1.0.1`. Run `pnpm exec shakespii lint` and `shakespii test` on the skill directory.
- `scripts/hero/` (`stage.ts`, `record.ts`, `storyboard.ts`, `README.md`): the third on-camera agent changes from ezio to cursor, including the `ezio-waiting` beat id and its transcript shim. Dev tooling only; nothing ships. The existing hero recording is not re-shot by this change.

### 2. Terminal detection

`src/features/workspace/logic/agent-provider-detection.ts`: remove `EZIO_COMMAND` and the label rule. A terminal running `ezio` or `ai-ezio` then returns `null` from detection, the same as any unknown command. No special message: Phingoo never launched ezio on the user's behalf outside the chip that is being removed.

### 3. Usage history

Facts checked on the operator's machine: `usage-ledger.json` holds ezio buckets on 51 of 176 days (the last on 2026-12-04) and 1,380 offset entries under the hax session root (438 KB of a 4.9 MB file). 48 of those entries still hold their per-file `contribution` detail; 2.0.0 has already sealed the other 1,332, which are older than 35 days. The insights database holds no provider-keyed ezio rows.

- New module `shared/models/retired-provider.ts`, the only source file that contains the retired name. It exports:
  - `RETIRED_PROVIDER_ID = "ezio"`, the raw id as stored in bucket keys;
  - `RETIRED_RECORD_ROOT = "/.local/state/ezio/sessions/"` and `RETIRED_HAX_ROOT = "/.local/state/hax/sessions/"`, the two old session roots;
  - `toUsageProvider(raw: string): UsageProvider`, which returns a current provider id unchanged and maps every other value, the retired id included, to `"other"`.
- `shared/models/usage.ts`: `UsageProvider` becomes `AgentProviderId | "other"`. The roll-up and series types that are keyed by `AgentProviderId` (`perProvider`, `tokens`, `ScopeRollupRow.provider`) are keyed by `UsageProvider`. `ProviderTelemetryInfo.id` stays `AgentProviderId`: it describes live drivers, and `other` has none.
- `services/usage/ledger.ts` `parseBucketKey` returns `toUsageProvider(parts[1])` instead of casting. This is for roll-up and display only. Code that must recognise a stored retired bucket compares the raw key, never the parsed provider; add `isRetiredBucketKey(key)`, which tests the raw provider segment against `RETIRED_PROVIDER_ID`. Two buckets that differ only by an unrecognised provider name add up under `other` in every roll-up; the builder confirms each aggregation site sums rather than overwrites.
- Cost: `services/usage/cost/pricing.ts` renames the `ezio` row to `other` with the same rate, so past cost totals do not change after the upgrade. Comment the row: today `other` holds only retired-ezio history, which ran on the Codex/OpenAI provider.
- Saved state format: `LEDGER_VERSION` stays 3, stored bucket keys are not rewritten, and the full offset entries under `RETIRED_HAX_ROOT` (`offset`, `mtime`, `ctx`, `contribution`) stay in the file. They are never scanned again, so their size is fixed. All three are needed for a downgrade; each was checked by running the 2.0.0 usage code on a 150-token hax history:

  | State handed to 2.0.0 | Total after its first sweep |
  |---|---|
  | version 3, hax offsets kept | 150 (correct) |
  | version 3, hax offsets removed | 300: the 2.0.0 hax driver re-reads every file from byte 0 |
  | version 4 | the ledger is rejected and rebuilt from the log files that still exist, so history whose logs are gone is lost |

- Sealing: `persist()` in `electron/main/services/usage-worker.ts` drops `contribution` from every entry older than 35 days before each save. Left as is, it would strip the retired entries too. If such a hax file is later truncated and the user downgrades, 2.0.0 can then no longer subtract the file's old usage and falls back to a full rebuild. Checked with 2.0.0 code on a ledger of 1,300 tokens, 1,000 of them from a log that no longer exists, after the other file shrank by 150: with the detail kept the total becomes 1,150 (correct); with it sealed the total becomes 150.
  - Move the seal step and the save out of the worker into an electron-free `persistSweepState(path, state, nowMs)` in `services/usage/sweep.ts`, together with `ACTIVE_HORIZON_MS`. The worker's `persist()` only calls it, so unit tests run the code the app runs.
  - It skips entries under `RETIRED_HAX_ROOT` and seals all others exactly as today.
  - Entries that 2.0.0 sealed before the upgrade cannot get their detail back. For those, a downgrade behaves as 2.0.0 does today.
- Existing v2 → v3 migration: `migrateStateV2toV3` still runs for version 2 files, with the same effect as today. Its guard `parsed.provider === "ezio"` would become false once `parseBucketKey` normalizes, and the corrupt 1,332,000-token bucket would survive. Remove the re-parse guard: `day.has(CORRUPT_BUCKET_KEY)` on the raw key is already an exact match on cwd, provider and model. `CORRUPT_BUCKET_KEY` is built from `RETIRED_PROVIDER_ID` and must keep its exact value; the old-root prune uses `RETIRED_RECORD_ROOT`.
- Full rebuild: when a sealed log file of any provider is truncated, `sweepFiles` (`services/usage/sweep.ts`) calls `resetState`, which empties the ledger and offsets and rescans every driver. Today that recovers ezio usage from the hax files. With the driver gone it would erase that history for good (checked: 150 tokens become 0). So `resetState` carries over the buckets for which `isRetiredBucketKey` is true and the full offset entries under `RETIRED_HAX_ROOT`, and clears everything else as today. No live driver produces those buckets, so the rescan cannot double-count them.
- Unreadable ledger: a missing file starts empty. Any other read error is thrown and the file is left alone, because with the driver gone an overwritten ledger would lose the ezio history for good. A file that cannot be parsed or is rejected is renamed to `usage-ledger.json.corrupt-<time>` before a fresh start. After a failed sweep whose reload also failed, the next run reloads before it sweeps.
- `services/usage/worktree-map.ts`: the dir-slug second pass exists for historic buckets whose cwd is a slug. Keep the behaviour, rename `ezioSlug` to `dirSlug`.
- Display: the usage popover and chart already build class names and colours from the provider string (`usage-prov--${provider}`, `var(--provider-${id})`). Replace `--provider-ezio` with `--provider-other` in each theme block of `src/styles/tokens.css`, set to a neutral, and rename the `--ezio` selectors in `insights.css`, `usage.css`, `sidebar.css` and `terminals.css` to `--other`, dropping the launcher-chip and sidebar-badge rules that no longer have a matching element. The label shown is `other`. `ai-14all-ux-design` governs the colour choice across the four themes.

### 4. Values saved by older versions

| Where | What may hold ezio | Required behaviour |
|---|---|---|
| `usage-ledger.json` | bucket keys, offsets | Kept as stored, read as `other` (§3) |
| `phingoo/install-attempts.json` | an `ezio` key | The file loads; the ezio entry is dropped; other entries are kept. Today `z.partialRecord(ProviderIdSchema, …)` decides this, so the builder writes the failing test first and fixes the loader if it rejects the whole file. |
| `cli-overrides.json` | an `ezio` key | Same as `install-attempts.json`: the key is dropped and the other paths are kept. |
| Saved terminals | `command: "ezio"` or `"whisper collab mount ezio"` | The terminal reopens as a bare shell. The command is not typed again, on restore or on restart. A valid `resumeCommand` of another agent saved on that terminal still works as before. |
| Agent-session registrations from `register_agent_session` | `provider: "ezio"`, `resumeCommand: "ezio --continue"` | `provider` is a free string there and stays accepted. The resume command is no longer offered, because `AGENT_BINARIES` no longer lists `ezio`. The builder confirms a stored registration with that command is skipped, not thrown on. |
| ai-whisper `state.db` | nothing after whisper 0.20 (schema v9 deleted the rows) | No change. A pre-0.20 database with an ezio binding must still not crash the reader: the binding's agent is read as a plain string. Covered by a test. |
| Diagnostics logs, Samantha slices | `provider: "ezio"` in old lines | Written once and not re-read; no handling. |

### 5. Tests

Unit: 49 test files mention ezio. Tests of removed code are deleted (`ezio-provider.test.ts`, the ezio cases in `cli-detection`, `registration-probe`, `legacy-detection`, `agent-skill-installer`, `hax-source`). Tests that used ezio as an arbitrary third provider move to cursor or antigravity. New tests, written first:

- `toUsageProvider`: current ids pass through; the retired id and an unknown string map to `other`.
- A ledger with retired-provider buckets yields an `other` roll-up row and series key, with the same token and cost totals as before the change.
- Upgrade from version 2 through `loadState`, using a fixture with the corrupt bucket, legitimate ezio buckets on the same and neighbouring days, and offsets under both old roots. Expect: the corrupt bucket is gone; every legitimate ezio bucket keeps its raw key and totals and rolls up as `other`; offsets under `RETIRED_RECORD_ROOT` are gone; hax, Claude and Codex offsets are unchanged. The existing v2 → v3 tests keep their independent literals and stay green.
- Version 3 load and save: `LEDGER_VERSION` is 3, and retired bucket keys and full hax offset entries come back unchanged.
- Sealing, through `persistSweepState` and a reload: a hax entry and a Claude entry are both older than 35 days and both hold `contribution`. The hax entry comes back unchanged in every field; the Claude entry has lost its `contribution`, as today. A hax entry that was already sealed loads and saves without error.
- Rebuild: a sealed Claude file is truncated in a state that holds retired buckets and hax offsets. Both survive with every field intact, Claude totals are rebuilt from the log, and a second sweep changes nothing.
- Downgrade, against the real 2.0.0 code: commit a bundle built with esbuild from the `v2.0.0` tag (`sweep.ts`, `ledger-store.ts` and the ezio driver) as `tests/fixtures/usage-v2.0.0.mjs`, excluded from lint and formatting, with a header naming the tag and the build command. A temporary home holds one hax session file. The 2.0.0 code sweeps and saves it, the new code loads it, sweeps it and saves it with `persistSweepState`, and the 2.0.0 code loads and sweeps it again. Two cases:
  - Unchanged file: the buckets and totals equal the first 2.0.0 sweep.
  - Stale and truncated file: the hax file is 40 days old, the ledger also holds an ezio bucket whose log no longer exists, and the hax file is truncated after the new code saves. The last 2.0.0 sweep reports `rebuilt: false`, the truncated file counts only what it still contains, and the other bucket is unchanged.

  Do not skip this test when the git tag is missing; the committed bundle makes it independent of the checkout.
- `install-attempts.json` with an ezio entry loads as in §4.
- Detection returns `null` for `ezio` and `ai-ezio` commands and labels.
- `TokenBurnChart`, for data that includes `other`: the legend and the series list hold only providers with data, in registry order with `other` last; `TOKEN_BURN_CONFIG.other` is `{ label: "other", color: "var(--provider-other)" }`; `ChartTooltipContent` given that config and an `other` payload shows the row as `other: <value>`. Recharts does not lay out bars in jsdom, so the drawn bar is covered by e2e below.
- `WorkspaceTable` colours an `other` share with `--provider-other`.
- A source scan: no file under `electron/`, `services/`, `shared/`, `src/` or `assets/` contains `ezio` (any case) except `shared/models/retired-provider.ts`.

E2E: update `agent-skill-install`, `plugins-whisper`, `usage-telemetry` and `workflow-attention-suppression` to the four-provider set. Add two cases that seed a ledger with a retired-provider bucket:

- Usage popover: an `other` row is shown. The seeded state also has a hax offset entry older than 35 days with `contribution`; after the app's first save, the entry in `usage-ledger.json` is unchanged. This covers the real worker path. The test waits for a change that only a save makes (a seeded stale Claude entry losing its `contribution`) before it checks.
- Insights dashboard (`insights-dashboard.test.ts`): the burn chart draws an `other` bar with non-zero height whose computed fill is the theme's `--provider-other` colour, the legend lists `other`, and hovering the bar shows an `other` row in the tooltip.

Run the full e2e suite before 2.0.1.

### 6. Docs

- `CHANGELOG.md` under Unreleased, `### Removed`: the ezio agent (launcher, skill install target, tell target, usage source), with one sentence that past ezio usage is shown as "other" and that files under `~/.config/ai-ezio` are left in place.
- `.claude/skills/ai-14all-ux-design/references/design-language.md` and its evals drop ezio from the provider palette. `README.md` has no ezio mention (checked). The website repo is out of scope here; check its agent list when 2.0.1 is released. Dated documents are not edited.

## Risks

- **Cost drift.** If `other` were left unpriced, weekly and monthly cost tiles would drop for any range that includes ezio days. The pricing rename in §3 prevents it; the roll-up test pins it.
- **Downgrade.** A later change that bumps the ledger version, or prunes or seals the hax offset entries, would again lose or double-count history in 2.0.0. The sealing and downgrade tests in §5 pin this.
- **Type fallout.** Widening `UsageProvider` to include `other` touches every place that indexes a provider-keyed record with it. `providerDef()` throws on unknown ids, so any caller reachable with a `UsageProvider` must not call it; `services/usage/snapshot.ts` only calls it for live drivers today, and typecheck enforces the rest.
- **Whisper tell with only two targets.** After the change the tell selector offers Claude and Codex. That matches what whisper accepts from Phingoo today; Cursor and agy as tell targets are a separate feature.

## Acceptance

1. Fresh profile: launcher, empty-slot launcher, plugins panel, install modal and tell selector show no ezio.
2. Profile seeded from a 2.0.0 ledger with ezio buckets: the usage popover shows an `other` row and the burn chart shows a coloured `other` bar with a legend entry and tooltip label; total tokens and total cost for the month equal the 2.0.0 values. The state file this version then saves gives the same totals when 2.0.0 opens it (downgrade test in §5).
3. `pnpm lint`, `pnpm typecheck`, the full unit suite and the full e2e suite pass.
4. The source scan in §5 passes.
5. `phingoo-session-status` is at 1.0.1 and passes `shakespii lint` and `shakespii test`.

## Suggested build order

1. `retired-provider.ts`, `UsageProvider` widening, ledger parse, raw-key v2 migration, `persistSweepState` with the sealing exemption, downgrade fixture and test, pricing, CSS token rename (history keeps working while the driver still exists).
2. Remove the usage driver and hax source, and add the rebuild carry-over in the same commit. Earlier, a rebuild would both keep and rescan ezio usage; later, it would lose it.
3. Remove the provider from the registry, detection, launcher, logo, probes, plugins panel and tell targets; add `USAGE_PROVIDER_DISPLAY` and fix the burn-chart config, series and legend and the workspace-table colour.
4. Remove the skill-installer target; harden `install-attempts.json` loading.
5. Skill text and version, tour copy, hero scripts, docs, changelog, source scan.
