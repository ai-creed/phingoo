# Attention Detector Design

**Date:** 2026-12-25
**Status:** Built (app integration); detector accuracy is tracked separately by
the benchmark under `scripts/attention-bench/` and is NOT claimed here.
**Supersedes in part:** the terminal-classifier half of
`2026-05-17-agent-session-attention-v2-design.md`.
**Keeps:** every rule of
`2026-07-05-attention-unification-workflow-suppression-design.md`.

## 1. What this is

Phingoo has to know, for each agent session, whether the agent is working,
waiting on the user, done, or failed. Until now it knew from two places:

1. a regex classifier in the renderer that ran over raw pty chunks
   (`classifyOutput`, 16 patterns), and
2. the agent telling the app over MCP (`report_session_status`), which costs
   model tokens on every report.

This change adds a third source that needs neither: a **detector in the main
process that reads what the agent already shows** — its rendered screen, and
the events its hooks and transcript emit — and never asks the agent to report
anything. It costs zero model tokens. It also adds desktop notifications, a
dock/taskbar badge, and settings for both.

The states are defined once, in `shared/models/agent-run-state.ts`
(`working | waiting | done | failed | unknown`), and the benchmark labels use
the same definitions.

## 2. Pieces and where they live

| Piece | Path | Runs in | Notes |
|---|---|---|---|
| Detector core | `services/attention/detector/` | anywhere (pure) | `AgentStateDetector`, per-CLI adapters, hook/transcript normalizers. No Node, Electron or xterm imports. |
| Detector service | `services/attention/attention-detector-service.ts` | main | Decides WHEN the core runs; one detector per agent terminal session. |
| Notifier | `services/attention/attention-notifier.ts` | main | Pure decisions + per-session memory + badge count. |
| Coordinator | `services/attention/attention-coordinator.ts` | main | Fans verdicts out to renderer / notifier / diagnostics; applies the renderer's context. |
| Electron wiring | `electron/main/attention-ipc.ts` | main | The only file that touches `Notification`, `app.setBadgeCount`, `ipcMain`. |
| Contracts | `shared/contracts/events.ts`, `shared/contracts/commands.ts` | both | Zod schemas + the `attention` slice of the preload API. |
| Renderer mapping | `src/features/terminals/logic/detector-attention.ts` | renderer | Verdict → `AgentAttentionReason` (source `detector`). |
| Renderer context | `src/features/terminals/logic/attention-context.ts`, `src/app/hooks/use-attention-publisher.ts` | renderer | What the renderer tells main. |
| Legacy classifier | `src/features/terminals/logic/agent-attention.ts` | renderer | Unchanged; now a fallback (§5.3). |

Main stays thin: `electron/main/index.ts` constructs the runtime and hands it
to `registerIpcHandlers`, which calls three one-line hooks from the existing
terminal fan-out (`noteOutput`, `noteExit`, `noteResize`) and one from the
settings write funnel (`applySettings`).

## 3. Detector core (summary)

`AgentStateDetector` fuses three evidence streams for one session:

- **screen** — `adapter.readScreen(frame)` on the rendered viewport
  (`ScreenFrame`: lines after cursor moves and redraws were applied, not the
  byte stream). Each adapter returns a state plus a stable rule id such as
  `claude.dialog` and, for `waiting`, the question text.
- **signal** — normalized hook/transcript events (`AgentSignal`:
  `turn-start`, `tool-start`, `tool-end`, `needs-input`, `turn-end`, `error`,
  `session-start`, `session-end`), and the agent's own **terminal state
  reports** (source `terminal`, see "Terminal state protocol" below).
- **lifecycle** — the process exit code.

**Fusion rule: the evidence whose state changed most recently wins.** A hook
that said "needs input" is overridden the moment the screen changes to the
spinner (the user answered). A repeat of the same state keeps its original
start time, so a stream of tool events does not keep out-dating the screen.
A process exit is final.

**Settle times.** A screen reading must hold for the adapter's settle time
before it is believed. Defaults (`adapters/shared.ts`): working 0 ms, waiting
250 ms, failed 500 ms, done 900 ms. "Done" has to outlast the gap between two
tool calls, when the spinner briefly disappears. Signals are believed at once.

`unknown` never displaces a known state: a screen the adapter does not
recognize leaves the verdict where it was.

**Terminal state protocol (OSC 7501).** Some CLIs write their state to the
terminal: `ESC ] 7501 ; state=working|blocked|done|idle|error[:app=…]
[:kind=…][:id=…][:msg=<base64>]`, BEL- or ST-terminated (recorded from Codex
>= 0.172, Qwen Code, Crush, Copilot CLI; Claude Code, Auggie and Droid send
only the query `7501;?`, which the app does not answer). It costs no tokens
and needs no plugin or hook trust. `detector/terminal-state.ts` (pure) turns a
report into an `AgentSignal` with source `terminal`: `working` → `turn-start`,
`blocked` → `needs-input` (detail: the CLI's own message, else the kind),
`done`/`idle` → `turn-end`, `error` → `error`. `TerminalStateReader` adds the
rules that need the previous report: `idle` after `error` does not clear the
failure; `clear` after `blocked` ends the question; a session's first `idle`
is `tentative` (believed only while the verdict is still `unknown`). The core
fuses these signals like any other, except that a reported state must stand
for `TERMINAL_STATE_HOLD_MS` first (working 150 ms, done 400 ms, blocked and
error 0): the CLIs report `done` for 68–374 ms before a tool call and
`working` for up to 128 ms at start-up (measured on the corpus; without the
hold Qwen Code produced a false `done` in about every second session with a
tool call). Verdict changes are back-dated to the report, like a settled
screen reading. The pty mirror hands the payloads over
(`PtyMirror.onOsc`, observational: the stream is parsed exactly as before) →
`TerminalEventHandlers.onTerminalState` → `AttentionDetectorService
.noteTerminalState`. Reports of sessions that are not tracked agents are
dropped.

## 4. Detector service (main)

### 4.1 Which sessions

Main spawns a login shell and never knows what runs in it; agent detection
stays where it already is (spec 2026-07-05 D3, `detectAgentProvider` in the
renderer). The renderer publishes, per workspace, the running processes it
detected as agents: `{terminalSessionId, worktreeId, command, label,
provider}` (§7). The service tracks exactly those. Nothing else is ever
sampled.

Adapter choice: `resolveAdapter(command, label)`; when that only yields the
generic fallback, `adapterById(provider)` (covers wrappers such as
`whisper collab mount claude`). The adapter is sticky — it is re-resolved
only while the session still runs on the generic fallback.

### 4.2 When it runs

Every pty session already has a headless `PtyMirror` in main
(`TerminalService.getMirror`). The service reads that mirror; it does not
parse bytes itself.

- `noteOutput(id)` — called from the terminal output fan-out for every
  session. For a session that is not a tracked agent it is one `Map` lookup.
  For a tracked one it schedules **one** sample `sampleIntervalMs` (100 ms)
  later; output that arrives while a sample is pending is covered by it. So:
  at most one sample per 100 ms per agent, and only while it produces output.
- After a sample, if the core reports a pending settle deadline
  (`nextDeadline()`), the same single timer is re-armed for it and the core
  is polled then — no new frame is needed for a state to settle.
- A session that is silent and settled holds **no timer**. With no agents
  running the service holds no timers and no detectors.
- `noteResize(id)` schedules a sample (the screen reflowed).
- `noteExit(id, code)` pushes the exit into the core, emits the lifecycle
  verdict and forgets the session.
- The mirror is looked up on every sample, so a replaced mirror is simply
  picked up; a missing or disposed one produces no frame and no error.
- A sample is taken the moment a session is first tracked: detection lags
  the launch, and the screen may already show the agent.

The clock and the timer functions are injected; unit tests drive a fake clock.

### 4.3 Output

`onVerdict(change)` fires only when the fused **state or detail** changes:
`{key, terminalSessionId | null, cwd, worktreeId, adapterId, provider,
verdict, previousState, hadTurn}`. `hadTurn` is true once the session has
been seen working or waiting; a `done` without it is an agent sitting at its
first prompt, not a finished turn.

An `unknown` verdict is emitted when the service **withdraws** its opinion
(session untracked, detector switched off). Consumers treat it as "the
detector no longer vouches for this session".

### 4.4 Signals and external sessions

```ts
interface AttentionSignalSink {
  pushSignal(
    target: { terminalSessionId: string } | { cwd: string },
    signal: AgentSignal,
    options?: { adapterId?: string },
  ): AttentionSignalResult;
}
```

`electron/main/attention-ipc.ts` exposes this as `runtime.signals`; the hook
receiver calls it.

- **By terminal session id** — the exact route. Every pty the app spawns has
  its id in its environment (`TERMINAL_SESSION_ENV_VAR`), so a hook running
  inside it can report it.
- **By cwd** — the signal goes to the one tracked agent session whose working
  directory contains that path (longest match). If two tracked sessions share
  the best match the signal is **dropped** (`ambiguous-cwd`): attributing a
  "needs input" to the wrong agent is a false "needs you", and the screen
  still covers both.
- **By cwd, CLI-aware** — a tracked session known to run a different CLI
  than the one reporting is not a candidate (a Codex hook never flips a
  Claude Code terminal).
- **External** — a cwd that matches no pty session creates a session keyed
  `cwd:<path>` (an agent the app did not spawn) — in the standalone notifier.
  **In the app this is switched off** (`externalSessions: false`): there the
  `ExternalSessionWatcher` owns external sessions (it also reads transcripts
  and expires silent ones) and `ExternalAttentionRouter` routes them; see
  the hooks spec §3a.

### 4.5 The agent left

A pty is a login shell: when the agent CLI quits, the shell prompt returns,
the adapter reads `unknown`, and the core (by design) keeps its last verdict.
The service therefore withdraws — emits `unknown` and starts the session over
with a clean core, still tracked — when:

- the agent's own **`session-end`** hook arrives for a pty session (at once);
- the screen has read **`unknown` at every sample for `unknownWithdrawMs`
  (10 s)** while a verdict stood, *and* the adapter had recognized at least
  one screen of this agent before (an agent it cannot read at all — hooks
  only — is never withdrawn for it). The run starts at the first unknown
  sample; a recognized frame ends it, a hook/transcript signal restarts its
  clock. At the deadline the screen is read once more through the session's
  single timer, because a silent shell prompt produces no output to sample.

Untracking (the renderer no longer lists the process) and the pty exit were
already withdrawals. Known limit: Claude Code versions that render inline
(2.1.118 in the corpus) leave their input box on screen after `/exit`; the
Claude adapter still reads that frame as `done`, so without the `session-end`
hook the verdict stands until the box scrolls away or the terminal is
cleared. That is an adapter question (`detector/adapters/claude.ts`).

## 5. Renderer: the `detector` attention source

### 5.1 Mapping

`AgentAttentionSource` gains `"detector"`
(`shared/models/agent-attention.ts`). `detectorVerdictToReason` maps:

| Verdict | Reason state |
|---|---|
| working | `active` |
| waiting | `waiting` (summary = the question) |
| done, after a turn | `ready` |
| done, no turn seen yet | `idle` |
| failed | `failed` |
| unknown | no reason (withdrawn) |
| any verdict with source `lifecycle` | no reason — the renderer's own exit handling already owns pty exits |

### 5.2 Authority

`detector` is authoritative like `mcp`/`workflow`: the latest verdict replaces
the previous one, no rank gate (`shouldReplaceAgentAttentionReason`). It is a
**process-level** reason, set by the new reducer action
`session/reportDetectorVerdict`, which

- may **lower** the process's attention (answered prompt: waiting → working),
- drops the legacy `terminal` reason it supersedes (keeps `lifecycle`),
- is pinned to the terminal session id (stale-session guard, as elsewhere).

Because the detector reads live state, the sidebar treats its reason as the
row state itself (`deriveState` in `sidebar-shell-summary.ts`): `waiting` →
needs-you, `active` → active, `ready` → ready, `idle` → idle — no recency
guess and no stale-by-age retirement. An unanswered prompt is still
unanswered two minutes later, and looking at it does not answer it:
`session/clearProcessAgentAttention` keeps live detector states (`waiting`,
`active`, `idle`) and acknowledges results (`ready`; `failed` on a sticky
clear, or by view as for every other source).
`resolveWorktreeObserveState` (ecosystem report, phone push) applies the same
"detector waiting does not retire" rule.

The Samantha wire contract predates this source; detector-sourced transitions
travel as `terminal` until that side adopts a new value (§10, decision 5).

### 5.3 What replaced what

- For a process the detector vouches for (any non-unknown verdict), the
  legacy classifier **does not run**: no `classifyOutput`, no classifier
  telemetry, and the coarse `deriveAttentionState` patterns are replaced by
  plain "activity" — the same muting self-reporting mode already applied.
- The legacy classifier remains the fallback for: agent processes the
  detector reads as `unknown` (unsupported CLI screens), the time before the
  first verdict, and everything when `attention.detector` is `"legacy"`. It
  comes back for a session when the detector withdraws.
- Plain (non-agent) shells are untouched: they keep the legacy patterns.
- MCP self-report keeps working exactly as before (session-level `mcp`
  reason, self-reporting mode) but is no longer required. The bundled skills
  are unchanged.

### 5.4 Workflow suppression (kept)

While a whisper workflow runs on a worktree, only the workflow may raise
"needs you" or "ready" (2026-07-05 D1, display-layer per D5):

- sidebar: under `suppressActionRequired`, a detector `waiting`/`failed`/
  `ready` falls through to plain active/idle; `active` still shows.
- notifier: no notification, and the session does not count toward the badge
  (the renderer publishes the suppressed worktree ids, §7).

State keeps recording every reason; nothing is dropped at the reducer.

## 6. Notifications

Decision logic is pure (`decideNotification`, `countWaiting`,
`formatNotification`) and unit-tested; Electron calls are injected.

- **When:** on *entry* into a state that is enabled for notification. Default:
  `waiting` only; `failed` and `done` are opt-in. One notification per entry;
  it re-arms only after the session leaves that state. A repeat of the same
  state (the question text changed) does not notify.
- **Not when:** notifications are off; that state's toggle is off; a workflow
  runs in the worktree; the window is focused **and** that session is on
  screen; or the state is `done` for an agent that never ran a turn. An entry
  that was not announced is not announced later either.
- **Content:** title `"<Agent> needs you — <branch>"` (or `failed` /
  `is done`); body = `verdict.detail` (the question; whitespace collapsed,
  capped at 240 characters) or a plain default.
- **Click:** shows and focuses the window, then sends
  `attention/focusSession`; the renderer selects workspace → worktree →
  process.
- **Badge:** number of sessions currently `waiting` (minus workflow-suppressed
  ones) — `app.setBadgeCount` on macOS/Linux, a taskbar overlay dot with a
  count description on Windows (Windows has no numeric badge).
- **Sound:** the notification's own sound; `sound: off` sets `silent`.

## 7. IPC

| Channel | Direction | Payload |
|---|---|---|
| `attention/verdict` | main → renderer | `{terminalSessionId, adapterId, verdict, hadTurn}` |
| `attention/focusSession` | main → renderer | `{terminalSessionId}` |
| `attention/externalVerdict` | main → renderer | `{workspaceId, worktreeId, adapterId, agentLabel, verdict, hadTurn, sessionCount}` — agents outside the app, per worktree |
| `attentionHooks:status` / `:preview` / `:apply` | renderer → main (invoke) | `{target, action}` — CLI id + `install`/`uninstall`; never a path |
| `attention:syncContext` | renderer → main (one-way) | `{workspaceId, resync, agents[], visibleTerminalSessionIds[], suppressedWorktreeIds[], worktreeLabels{}}` |

All three carry ids and display labels only; main resolves the working
directory from its own terminal session table (AGENTS.md trust boundary).
`syncContext` is Zod-validated in main; invalid payloads are dropped.

The context is a full snapshot of the **active workspace's** agents; main
treats it as authoritative for that workspace only, so agents in a workspace
that is not in view stay tracked. The first publish per workspace after a
renderer (re)load carries `resync: true` and main replays the current
verdicts.

The preload exposes this as `window.phingoo.attention` (optional in the
contract; the renderer wrapper `src/lib/attention-client.ts` degrades to
no-ops when it is absent).

## 8. Settings

`settings.json` gains one group (defaults in parentheses):

```
attention.detector        "screen" | "legacy"   ("screen")
attention.notifications   boolean               (true)
attention.sound           boolean               (true)
attention.notifyWaiting   boolean               (true)
attention.notifyFailed    boolean               (false)
attention.notifyDone      boolean               (false)
```

Settings dialog → **Attention**. `detector` is applied live from the
`settings:write` funnel: switching to `legacy` stops all sampling and
withdraws every verdict (the legacy classifier resumes at once); switching
back re-reads every tracked screen. The notifier reads the saved settings at
decision time.

## 9. Diagnostics

`AgentAttentionLogger` gains a `detector` event, written by main on every
verdict change: `{ts, worktreeId, terminalSessionId, provider, adapter,
state, source, rule, detail}`. `rule` is the stable rule id. `detail` is text
read off the screen, so `sampled` mode redacts it (as it redacts classifier
samples). The logger stays opt-in (`PHINGOO_AGENT_ATTENTION_LOG`).

## 10. Open decisions for the owner

1. **AGENTS.md scope lines.** AGENTS.md says the app "does not push to vendor
   APIs" and lists "vendor-specific or push-direction agent API integrations"
   as deferred scope. This design adds per-CLI **screen adapters** (reading,
   not pushing — arguably in scope) and expects a **hook receiver** plus small
   per-vendor plugins that install hooks into each CLI's config (vendor
   specific, and the plugins write into vendor config). Nothing here calls a
   vendor API. The owner should decide whether to amend those two lines;
   AGENTS.md was deliberately not edited.
2. **`ready` while you are looking at it.** A finished turn shows `ready` on
   the row even when that session is on screen, until it is selected again or
   the next turn starts. The alternative is to show `idle` for a turn that
   ended in view.
3. **Agent exits, shell stays.** Resolved in §4.5 (10 s of unrecognized
   screen, or the `session-end` hook). Open: the 10 s value, and the inline
   Claude Code exit screen noted there.
4. **External sessions in the UI.** Resolved as the smallest slice: an
   external agent whose directory lies inside a worktree of an open workspace
   shows on that worktree's session (hooks spec §3a); others only notify.
   There is still no list of external agents.
5. **Samantha contract.** Detector transitions are sent as `source:
   "terminal"`; adding a `detector` value needs a coordinated change.
6. **Notifications in `legacy` mode.** The notifier is driven by detector
   verdicts only, so `legacy` mode has no desktop notifications.
7. **Sound.** Uses the OS notification sound (`silent` flag). A bundled
   custom sound would need an asset and a renderer or native player.
8. **Phone push.** `services/xbp/push-wake-attention-detector.ts` is
   unchanged; it sees detector states through the session report like any
   other source. Its 10-minute re-arm window and the desktop notifier's
   "once per entry" rule are separate mechanisms.
9. **MCP self-report.** Left on. Once the benchmark targets are met the
   session-status skill could stop asking agents to report, which is where
   the token saving actually lands.

## 11. Tests

- `tests/unit/attention/attention-detector-service.test.ts` — fake mirrors +
  fake clock: zero work for non-agents, coalescing, settle deadlines, no
  timer when silent, exit, resize, mirror replacement/disposal, signals by
  id / cwd / ambiguous / external, enable/disable.
- `tests/unit/attention/attention-notifier.test.ts` — every decision branch,
  de-duplication and re-arm, badge count.
- `tests/unit/attention/attention-coordinator.test.ts` — fan-out, workspace-
  scoped untracking, resync replay, settings switch, exit.
- `tests/unit/terminals/{detector-attention,attention-context,use-terminal-runtime}.test.ts`,
  `tests/unit/workspace/{workspace-state,sidebar-shell-summary,resolve-worktree-observe-state,samantha-slice-builder}.test.ts`,
  settings and logger tests.
- `tests/e2e/attention-detector.spec.ts` with
  `tests/e2e/fixtures/fake-claude-tui.mjs` — a stand-in agent draws a Claude
  Code permission dialog, then the spinner, then the idle prompt; the sidebar
  shows waiting → working → ready via the detector.
