# Claude Code and Codex attention detection — extraction design

Draft for review · 27 December 2026 · Phingoo

## Goal and why

When several agents are running, the sidebar should tell the user which terminal needs a decision, which is working and which has finished. A quoted permission prompt in a test log should stay quiet. A real request for a decision should remain visible even if the terminal has returned to an idle prompt.

Phingoo currently matches raw terminal chunks and accepts agent reports through `report_session_status`. Chunk patterns can confuse printed text with live UI. Self-reporting requires cooperation and consumes tokens. Reuse the existing terminal mirror and read the matched conversation's last completed reply to reduce both problems. Runtime detection must be deterministic and use zero model tokens.

[PR #42](https://github.com/ai-creed/phingoo/pull/42) is a source of components and test data. Review of `69e2e283` against `f732914` found 526,137 additions across 3,450 files. In a simulated replay through its app service, screen readers caught all 172 scored waits across 96 real-model sessions. Strict time agreement was 97.93% over 4.34 hours. All waits were permission requests or forced dialogs. These observations justify a trial. They establish neither conversational accuracy nor token savings.

## Non-goals

- Merging the PR branch, importing its history or committing the recording corpus, generated scoreboard or bulk fixtures.
- Supporting external terminals, scanning the machine for live agents, adding providers beyond Claude Code and Codex, installing hooks or editing agent configuration.
- The combined signal engine, OSC 7501, marketplace plugins, standalone notifier, desktop alerts, new settings UI, updater changes or a public benchmark.
- Runtime inference, including Jev, embeddings or remote classification. No automatic promotion, label-review UI or requirement for the owner to label examples.

## Behavior

### Four independently reviewable stages

| Stage | Deliverable | Effect on users |
| --- | --- | --- |
| 1. Screen readers | Two pure readers, screen stabilization, small fixtures and local replay | Existing reporting stays in charge. |
| 2. Conversational waiting | Session-bound transcript readers, deterministic intent rules and historical evaluation | Offline evaluation only. |
| 3. Shadow evaluation | Run the candidates alongside existing reporting in an opt-in development build | Existing reporting alone drives visible state and alerts. |
| 4. Selective promotion | Separate reviewed change for each qualifying CLI and capability or explicitly listed group | Only promoted decisions change authority. |

Stages 1–3 deliver an evaluation even if nothing qualifies. Approval of this design does not promote any capability.

### 1. Extract the screen readers

Start a clean branch from master for implementation. Before retiring the source branch, preserve the corpus, held-out recordings and split metadata locally outside Git. Verify the copy against the source file inventory and checksums. Keep its source commit and CLI versions with it. The old held-out split is useful for regression tests. Builders can read it, so reserve fresh data for evaluation.

Take only the needed parts of these six files from [the reviewed revision](https://github.com/ai-creed/phingoo/tree/69e2e28399edb6650ecd3af0c12c247439a2614a), totalling 857 lines before trimming.

| Source | Reuse |
| --- | --- |
| `services/attention/detector/adapters/{claude,codex}.ts` | Provider-specific dialog, spinner, composer and failure recognition. |
| `services/attention/detector/{screen-frame,adapters/shared}.ts` | Viewport extraction and common reading helpers. |
| `services/attention/detector/types.ts`, `shared/models/agent-run-state.ts` | Minimal frame, state and evidence types. Omit unused signal contracts. |

Use `TerminalService.getMirror(terminalSessionId)` and the existing `PtyMirror`. Read the active buffer, dimensions, cursor, alternate-screen flag and title where available. Reuse Phingoo's provider detection. Leave plain shells and unsupported providers unchanged. Keep privileged reads in services, main wiring thin, and shared IPC contracts typed. The renderer supplies identifiers only. Never accept paths from it.

Keep one candidate per terminal instance. Schedule a sample on the first output or resize in a burst. Later output must not postpone it. Wake separately for pending deadlines. Recheck the latest frame before accepting a pending change. A new candidate cancels an incompatible deadline. Test a working frame at 0 ms, a live approval at 50 ms and a stale working deadline at 150 ms. Only the approval may settle. Redraws with the same candidate state preserve the original start time even when text changes. Unknown frames cancel pending changes. Reject stale timers and asynchronous results after a restart, new turn or rebinding. Never take ownership of or dispose the shared mirror.

**Initial tuning values, my call.** Start with the PR service's 100 ms coalescing interval and the reader timings below. Replay must exercise the same scheduling and decision code as the live service. Measure delay at emission, including scheduling and settling.

| Reader | Working | Waiting | Completed | Failed |
| --- | ---: | ---: | ---: | ---: |
| Claude Code | 0 ms | 250 ms | 400 ms | 500 ms |
| Codex | 50 ms | 250 ms | 250 ms | 500 ms |

An initial idle composer is idle. A user-opened picker, quoted prompt or reconnect overlay alone cannot establish a wait or completion. A real unanswered dialog survives viewing and silence. Confirmed approval, denial or cancellation ends the wait even if work does not resume. A picker or reconnect that obscures an established prompt counts as unrecognized until clearer evidence appears. A transient unrecognized frame supplies no new verdict. Recheck sustained unrecognized output after 10 seconds and withdraw the old guess if still unrecognized. A confirmed return to shell or terminal exit withdraws immediately. A missing sample alone cannot confirm exit. Preserve existing process-exit handling.

### 2. Distinguish a required answer from an optional follow-up

Use the screen for live activity and explicit prompts. At a possible turn end, read only the latest completed main-agent response **for that terminal's current conversation and turn**. Adapt the format handling in `services/attention/transcript/{claude,codex}.ts`. The PR clips details to 240 characters. Classify before clipping so a closing question survives a long answer.

Bind the provider and conversation ID to the current workspace, worktree, terminal session and launch generation. A current `register_agent_session` registration or explicit resume ID can supply that binding. Parse only recognized resume forms as data. Never execute a resume command to discover a transcript. Verify the ID in the provider’s own records. A worktree path, directory, timestamp or most recently modified file alone cannot establish identity. Ignore stale persisted registrations, partial messages, subagent replies, tool output and prior turns. If identity or completion cannot be verified, return unknown for conversational intent. Continue evaluating screen evidence. Do not broaden discovery to recover a missing match.

**Turn boundaries, my call.** Require a fresh start marker for the current turn and an unambiguous completion in that conversation. Abstain if two live terminals claim the same conversation. A settled completion withdraws working. Until the reply is verified, conversational intent is unknown. Retry delayed transcript writes for up to two seconds while the same turn stays idle. Discard retries on renewed activity, rebinding, exit or failure. Treat truncation, refusal, interruption, abort and empty completions as unknown unless explicit error evidence establishes failure.

| Observed evidence | Candidate |
| --- | --- |
| Spinner, active execution or a new turn in progress | Working |
| Live approval, trust, choice or question dialog requiring input | Explicit waiting |
| “Which database should the migration target?” | Conversational waiting |
| “I need your approval before I can continue.” | Conversational waiting |
| “Migration complete. Would you like me to commit?” | Ready when committing was optional |
| “Tests passed. Let me know if you want changes.” | Ready |
| Unrecovered agent error | Failed |
| Missing or ambiguous evidence, including an unclear dependency on an earlier instruction | Unknown for the affected decision |

A question mark alone is insufficient. Ignore examples, code blocks and quoted questions as standalone triggers. Classify required decisions and requests for missing information as waiting. Completed work with an optional next step is ready. An explicit outstanding blocker takes precedence over a completed subtask. Abstain on unsupported language or when the reply alone cannot distinguish the cases. An idle composer after work establishes a possible turn end, not proof of readiness. Never let a late transcript override a live dialog, resumed work or a newer turn.

### 3. Evaluate without driving the UI

Keep existing MCP, regex, workflow and lifecycle authority during evaluation. Candidate verdicts cannot change sidebar rows, badges, phone reports, sounds, notifications, task descriptions or resume registration. Do not send candidate verdicts through live attention actions. Only the workflow may raise actionable attention while it owns a worktree.

**Local replay.** Keep evaluation tooling outside production dependencies. Adapt the PR's replay, label and scoring helpers to read a user-selected local corpus. Compare current candidates with the shipped regex policy on the same sequences. Label the last-regex-only variant separately. Compare against self-report where recorded. Report missing baselines explicitly. Ordinary tests and CI run with small sanitized fixtures and no private corpus or model credentials.

**Historical conversations.** Use available status reports as provisional labels. Existing MCP diagnostics can be worktree-scoped. Associate a report with a terminal only if the conversation and turn are unambiguous. Never infer a wait subtype from a bare `waiting` report. If the subtype is missing, report it only in combined wait diagnostics. Sample agreements and disagreements, reserving an untouched random evaluation sample by conversation before tuning. Save the split seed and membership locally. Keep targeted error analysis separate from the random score. Historical text can test conversational decisions. It cannot recreate live terminal screens or establish precise prompt onset.

**Benchmark labelling only.** Use fresh, non-persistent CLI sessions with tools disabled. Claude labels Claude excerpts and Codex labels Codex excerpts. By default, pass only the preceding user request and final reply as data, removing embedded status calls, self-reports and predictions. Skip external labelling if the required isolation or blinding cannot be guaranteed. Never upload screen snapshots, full recordings or the corpus. Return waiting, ready or uncertain. Cache labels locally by sample, rubric and labeller version. Fall back to available self-reports when the CLI is unavailable. Report model and self-report agreement separately as proxies. Neither is human-verified truth. No routine manual labelling. Account for benchmark tokens separately from runtime detection and remaining MCP costs.

**Live evidence.** Require explicit opt-in in development. Record timestamped candidate changes and self-reports, plus selective screen snapshots at transitions, disagreements and occasional random intervals. Store outside Git with a configurable space cap and automatic expiry. Capture failure must never block terminal I/O. Disabling capture stops new writes. Leave packaged-build raw-capture restrictions intact. Never put screen or transcript text in ordinary diagnostics. Treat missing frames, timing gaps and uncertain labels as limitations in the report.

### 4. Decide promotion manually

Report each CLI separately for working, explicit waiting, conversational waiting, ready and failed. Do not pool rare failures with common states. Each row shows labelled and predicted counts, true positives, false positives, misses, abstentions, uncertain or unlabelled cases, label source, versions, elapsed coverage, precision, recall and p95 delay.

| Measure | Promotion requirement |
| --- | --- |
| Precision, correct predictions divided by all scored predictions for that capability | Strictly above 99% |
| Recall, matched reference events divided by all scored reference events for that capability | Strictly above 99% |
| Detection delay from independently observed onset to emitted verdict | p95 below 2 seconds |
| Runtime detector model tokens | Zero |

**Scoring convention, my call.** Score distinct state entries per session and turn. For timed observations, match only the first entry emitted at or after the reference start and before its end for the same capability. An early prediction that persists into the interval cannot claim a match. Score only labelled spans. Score untimed historical examples once per completed reply and omit them from latency. Count duplicate re-entries as extra predictions. An abstention throughout a labelled interval is a miss. Count unmatched references even when delay cannot be measured. Report nearest-rank p95 delay for matched entries with reliable timestamps and show missing timing coverage. A snapshot triggered by the candidate cannot independently timestamp the onset. Unknown labels stay outside the scored denominator and remain visible. Time-weighted agreement is secondary.

Use **eligible**, **below threshold** or **insufficient evidence**. Show every measured miss by local case ID. An unmeasurable metric, absent class, unreliable timing or inadequate sample cannot pass. Minimum evidence per capability, especially rare failures, remains open for promotion review. Until established, report provisional scores and mark otherwise passing rows insufficient. The report never changes runtime behavior.

Promotion requires a separate reviewed, reversible code change. Map working to `active`, both wait types to `waiting`, and ready and failed to their namesakes. Idle before a first turn is neutral. Unknown withdraws the candidate and returns control to the existing fallback. Keep the detector primary only for promoted capabilities. Preserve self-report authority for unpromoted semantic decisions. Use a fresh same-turn self-report as fallback when promoted evidence is unavailable. Without one, retain the existing fallback chain. For example, a promoted working reader can show a running turn while MCP still decides between conversational waiting and ready. A promoted ready decision cannot clear an unresolved wait. Preserve workflow suppression, lifecycle failure, task metadata and resume registration. Keep existing behavior for unsupported agents. If deterministic intent rules plateau, retain selective self-reporting.

## Decision log

| Decision | Alternatives considered | Choice and reason |
| --- | --- | --- |
| Scope | Merge after removing recordings, or extract by file | Extract two readers. Deleting data alone leaves 59,744 additions and the branch history. |
| Waiting | Explicit dialogs only, or include conversational blockers | Include required answers. Optional offers stay ready to avoid false alerts. |
| Evidence | Screen alone, screen plus transcript, or self-report alone | A matched final reply preserves text that scrolled away. The screen shows transient dialogs. |
| Classification | Rules or an additional local model | Rules only. A model layer is disproportionate to this feature. |
| Labels | Self-report alone, owner review, or a blinded CLI sample | Same-provider sampling with self-report fallback avoids owner labelling and cross-provider disclosure. |
| Capture | Full recording, verdicts only, or selective snapshots plus verdicts | Selective opt-in capture gives diagnostic evidence with bounded storage. |
| Rollout | Time agreement or per-state metrics, whole CLI or individual capabilities, automatic or manual | Review precision, recall and delay per capability. A weak conversational reader need not block a reliable prompt reader. |
| Fallback | Always-on reports, selective reports or manual mode switching | Selective MCP reports retain semantic information while reducing routine calls. |
| Engineering defaults, my call | Separate replay timers or shared scheduling, guessing or abstaining on ambiguous identity | Shared scheduling exposes actual delay. Abstention protects other terminals. |

## Acceptance criteria

1. The extraction starts without the PR history. The verified local recordings remain replayable. The tracked diff contains only selected fixtures, source, tests and supporting documentation.
2. Both readers pass positive and negative screen cases with the same timing code in replay and live evaluation. Opening a menu, scrolling past a quoted prompt or returning to shell cannot leave a false wait.
3. Two same-provider terminals in one directory never exchange evidence. Missing registration, stale resume data, delayed replies and old timers cannot overwrite current state.
4. Tests distinguish required decisions from optional offers, including long replies, quoted questions and ambiguous text. Runtime makes no model calls.
5. With shadow evaluation on or off, identical live inputs produce identical user-visible reporting. A suppressed workflow stays suppressed. Capture is opt-in, bounded and absent from packaged builds.
6. Replaying identical local inputs with cached labels yields the same scores. Results separate label sources, both wait types, CLIs, misses, unknowns and timing gaps. No private examples or service logins are required in CI.
7. Scores exactly at 99% or p95 exactly two seconds fail their respective thresholds. Missing evidence never qualifies. No benchmark run or application restart changes reporting authority.
8. Any later promotion demonstrates the selected capability, fallback on unknown evidence, coexistence with unpromoted capabilities and rollback. Other CLI and workflow behavior remains unchanged.

## Verification

- Write failing cases before each behavior change. Place new tests under the owning domain in `tests/unit/`. Use short, disposable test roots and isolate the process home for filesystem tests. Avoid running the original notifier installer tests against real settings.
- Run targeted Vitest suites for the readers, transcript matching, scoring and existing terminal/workspace attention. Run `pnpm lint`, `pnpm format` and `pnpm typecheck` against the extracted branch.
- Extend `tests/e2e/session-attention.spec.ts` or an adjacent feature spec with fake Claude and Codex terminals. Exercise approval → working → ready, two terminals, workspace switching, workflow suppression, restart and shell exit. Check the running app before claiming a user-visible change.
- Replay the preserved corpus locally and run the separate historical evaluation. Compare default and opt-in development runs. Inspect retention, packaged capture rejection, no changes to live attention and the report for missing labels or insufficient evidence. Record source revision, configuration, CLI versions and counts alongside results.

## Left to the builder

Choose internal module boundaries, the local replay command, fixture selection, capture directory, opt-in control, sampling interval and conservative retention defaults. Document those choices and provide a repeatable local command. Keep the benchmark usable without a model call when cached labels exist. The evidence minimum and any change of reporting authority belong to a later explicit promotion review.
