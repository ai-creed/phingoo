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
- A ledger migration that rewrites or deletes ezio buckets.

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
- `src/features/insights/widgets/TokenBurnChart.tsx` builds its legend from `AGENT_PROVIDERS.slice(0, 3)`. With ezio gone that would silently become Claude, Codex, Cursor. Replace the slice with the providers that actually have data in the charted range (the `providers` list the component already computes), in registry order with `other` last.
- Copy: the onboarding tour step (`tour-steps.ts`) reads "Click + to start Claude, Codex, Cursor or Antigravity in the focused terminal. Mount two for a collab." Only Claude and Codex can be mounted into a collab; the sentence stays accurate because mounting is a separate clause.
- Bundled skill `assets/agent-skills/phingoo-session-status/SKILL.md`: remove the three ezio mentions (provider list, the `"ezio"` provider value, the `ezio --continue` resume recipe) and bump `version` to `1.0.1`. Run `pnpm exec shakespii lint` and `shakespii test` on the skill directory.
- `scripts/hero/` (`stage.ts`, `record.ts`, `storyboard.ts`, `README.md`): the third on-camera agent changes from ezio to cursor, including the `ezio-waiting` beat id and its transcript shim. Dev tooling only; nothing ships. The existing hero recording is not re-shot by this change.

### 2. Terminal detection

`src/features/workspace/logic/agent-provider-detection.ts`: remove `EZIO_COMMAND` and the label rule. A terminal running `ezio` or `ai-ezio` then returns `null` from detection, the same as any unknown command. No special message: Phingoo never launched ezio on the user's behalf outside the chip that is being removed.

### 3. Usage history

Facts checked on the operator's machine: `usage-ledger.json` holds ezio buckets on 51 of 176 days (the last on 2026-12-04) and 162 offsets under the hax session root. The insights database holds no provider-keyed ezio rows.

- New module `shared/models/retired-provider.ts`, the only source file that contains the retired name. It exports `RETIRED_PROVIDER_ID = "ezio"` and `toUsageProvider(raw: string): UsageProvider`, which returns a current provider id unchanged and maps every other value, the retired id included, to `"other"`.
- `shared/models/usage.ts`: `UsageProvider` becomes `AgentProviderId | "other"`. The roll-up and series types that are keyed by `AgentProviderId` (`perProvider`, `tokens`, `ScopeRollupRow.provider`) are keyed by `UsageProvider`. `ProviderTelemetryInfo.id` stays `AgentProviderId`: it describes live drivers, and `other` has none.
- `services/usage/ledger.ts` `parseBucketKey` returns `toUsageProvider(parts[1])` instead of casting. Stored bucket keys are not rewritten, so the file stays readable by 2.0.0 if someone downgrades. Two buckets that differ only by an unrecognised provider name add up under `other` in every roll-up; the builder confirms each aggregation site sums rather than overwrites.
- Cost: `services/usage/cost/pricing.ts` renames the `ezio` row to `other` with the same rate, so past cost totals do not change after the upgrade. Comment the row: today `other` holds only retired-ezio history, which ran on the Codex/OpenAI provider.
- Offsets: the ledger-state version goes from 3 to 4 with a migration that removes offsets whose path is under `/.local/state/hax/sessions/`, the same way `migrateStateV2toV3` removed the older ezio root. Those files are never scanned again. `RETIRED_EZIO_ROOT` and `CORRUPT_BUCKET_KEY` in `ledger-store.ts` keep working and take the retired name from the new module.
- `services/usage/worktree-map.ts`: the dir-slug second pass exists for historic buckets whose cwd is a slug. Keep the behaviour, rename `ezioSlug` to `dirSlug`.
- Display: the usage popover and chart already build class names and colours from the provider string (`usage-prov--${provider}`, `var(--provider-${id})`). Replace `--provider-ezio` with `--provider-other` in each theme block of `src/styles/tokens.css`, set to a neutral, and rename the `--ezio` selectors in `insights.css`, `usage.css`, `sidebar.css` and `terminals.css` to `--other`, dropping the launcher-chip and sidebar-badge rules that no longer have a matching element. The label shown is `other`. `ai-14all-ux-design` governs the colour choice across the four themes.

### 4. Values saved by older versions

| Where | What may hold ezio | Required behaviour |
|---|---|---|
| `usage-ledger.json` | bucket keys, offsets | §3 |
| `phingoo/install-attempts.json` | an `ezio` key | The file loads; the ezio entry is dropped; other entries are kept. Today `z.partialRecord(ProviderIdSchema, …)` decides this, so the builder writes the failing test first and fixes the loader if it rejects the whole file. |
| Agent-session registrations from `register_agent_session` | `provider: "ezio"`, `resumeCommand: "ezio --continue"` | `provider` is a free string there and stays accepted. The resume command is no longer offered, because `AGENT_BINARIES` no longer lists `ezio`. The builder confirms a stored registration with that command is skipped, not thrown on. |
| ai-whisper `state.db` | nothing after whisper 0.20 (schema v9 deleted the rows) | No change. A pre-0.20 database with an ezio binding must still not crash the reader: the binding's agent is read as a plain string. Covered by a test. |
| Diagnostics logs, Samantha slices | `provider: "ezio"` in old lines | Written once and not re-read; no handling. |

### 5. Tests

Unit: 49 test files mention ezio. Tests of removed code are deleted (`ezio-provider.test.ts`, the ezio cases in `cli-detection`, `registration-probe`, `legacy-detection`, `agent-skill-installer`, `hax-source`). Tests that used ezio as an arbitrary third provider move to cursor or antigravity. New tests, written first:

- `toUsageProvider`: current ids pass through; the retired id and an unknown string map to `other`.
- A ledger with retired-provider buckets yields an `other` roll-up row and series key, with the same token and cost totals as before the change.
- Ledger state v3 → v4 drops hax offsets, keeps the rest, and is a no-op when run twice.
- `install-attempts.json` with an ezio entry loads as in §4.
- Detection returns `null` for `ezio` and `ai-ezio` commands and labels.
- `TokenBurnChart` legend lists only providers with data.
- A source scan: no file under `electron/`, `services/`, `shared/`, `src/` or `assets/` contains `ezio` (any case) except `shared/models/retired-provider.ts`.

E2E: update `agent-skill-install`, `plugins-whisper`, `usage-telemetry` and `workflow-attention-suppression` to the four-provider set, and add one usage case that seeds a ledger with a retired-provider bucket and expects an `other` row in the popover. Run the full e2e suite before 2.0.1.

### 6. Docs

- `CHANGELOG.md` under Unreleased, `### Removed`: the ezio agent (launcher, skill install target, tell target, usage source), with one sentence that past ezio usage is shown as "other" and that files under `~/.config/ai-ezio` are left in place.
- `.claude/skills/ai-14all-ux-design/references/design-language.md` and its evals drop ezio from the provider palette. `README.md` has no ezio mention (checked). The website repo is out of scope here; check its agent list when 2.0.1 is released. Dated documents are not edited.

## Risks

- **Cost drift.** If `other` were left unpriced, weekly and monthly cost tiles would drop for any range that includes ezio days. The pricing rename in §3 prevents it; the roll-up test pins it.
- **Type fallout.** Widening `UsageProvider` to include `other` touches every place that indexes a provider-keyed record with it. `providerDef()` throws on unknown ids, so any caller reachable with a `UsageProvider` must not call it; `services/usage/snapshot.ts` only calls it for live drivers today, and typecheck enforces the rest.
- **Whisper tell with only two targets.** After the change the tell selector offers Claude and Codex. That matches what whisper accepts from Phingoo today; Cursor and agy as tell targets are a separate feature.

## Acceptance

1. Fresh profile: launcher, empty-slot launcher, plugins panel, install modal and tell selector show no ezio.
2. Profile seeded from a 2.0.0 ledger with ezio buckets: the usage popover shows an `other` row; total tokens and total cost for the month equal the 2.0.0 values.
3. `pnpm lint`, `pnpm typecheck`, the full unit suite and the full e2e suite pass.
4. The source scan in §5 passes.
5. `phingoo-session-status` is at 1.0.1 and passes `shakespii lint` and `shakespii test`.

## Suggested build order

1. `retired-provider.ts`, `UsageProvider` widening, ledger parse, pricing, v4 offset migration, CSS token rename (history keeps working while the driver still exists).
2. Remove the usage driver and hax source.
3. Remove the provider from the registry, detection, launcher, logo, probes, plugins panel and tell targets; fix the burn-chart legend.
4. Remove the skill-installer target; harden `install-attempts.json` loading.
5. Skill text and version, tour copy, hero scripts, docs, changelog, source scan.
