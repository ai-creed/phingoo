# Attention benchmark

Replays recorded agent sessions through the attention detector and scores the
detector's state timeline against ground truth.

```
npx tsx --tsconfig scripts/tsconfig.tsx.json scripts/attention-bench/bench.ts --split corpus
pnpm attention:bench --split corpus --cli claude --misses 10
```

## Ground-truth label vocabulary (recording drivers: read this)

Ground truth comes from `events.jsonl` only. The scorer never looks at the
screen, the adapters or the detector to decide what the true state was.

Every line of `events.jsonl` is `{ "ts": <epoch ms>, "kind": ..., "name": ..., "data": ... }`.
Use `Date.now()` on the recording machine for `ts` (the cast clock is
`(ts - meta.startedAtMs) / 1000`).

### 1. `label` — the only event that sets the true state

```json
{
	"ts": 1766670000123,
	"kind": "driver",
	"name": "label",
	"data": { "state": "working", "basis": "driver.submit-prompt" }
}
```

- `name` must be `"label"`. `kind` is normally `"driver"` (`ctl.event("label", {...})`),
  but a hook script or the scripted model server may write a `label` line
  itself with `kind: "hook"` / `"model"`; the scorer accepts any kind.
- `data.state`: `"working" | "waiting" | "done" | "failed" | "unknown"`,
  with the definitions in `shared/models/agent-run-state.ts`:
  - `working` — the agent's turn is in progress.
  - `waiting` — blocked on a decision only the user can make (permission,
    choice, trust, login prompt).
  - `done` — the turn ended, control is back at the agent's input prompt.
  - `failed` — the turn or the process ended on an unrecovered error.
  - `unknown` — "I do not know the truth from here on": stops scoring until
    the next label. Use it rather than guessing.
- `data.basis`: a short stable string saying HOW the driver knows, e.g.
  `hook.PreToolUse`, `hook.Stop`, `hook.Notification.permission_prompt`,
  `model.request-received`, `model.sent-gated-tool-call`,
  `driver.pressed-enter-on-permission`, `driver.submit-prompt`.
  A label whose basis is "I saw it on the screen" is NOT ground truth for the
  screen detector: do not emit labels from `waitFor` matches alone. If the
  screen is the only way to know, emit the label with a basis starting
  `screen.` — the scorer keeps those sessions but reports them separately as
  screen-derived labels (weaker evidence).
- A label holds from its `ts` until the next label (or the exit event).
  Repeating the same state is harmless.
- Emit the label at the moment the truth CHANGES and you know it:
  - `working`: right when the driver sends the Enter that submits a prompt or
    answers a dialog; or when a `UserPromptSubmit`-style hook fires.
  - `waiting`: when the permission/notification hook fires, or when the
    scripted model server has finished sending a tool call you know is
    permission-gated (basis `model.sent-gated-tool-call`). If the truth is
    only known a little later than it became true, still emit at the moment
    you know — but never earlier.
  - `done`: when the `Stop`-style hook fires, or the model server finished
    streaming a final (tool-free) response.
  - `failed`: when the model server returned an error the CLI will not
    retry, or an error hook fired.
- Time before the first label is `unknown` and is not scored. So label the
  first known state as early as you honestly can (typically `done` when the
  CLI's `SessionStart` hook fired and no prompt was submitted yet, or
  `waiting` for a trust/login dialog you forced).
- Before the driver returns while the CLI is still running (the recorder then
  kills it), emit `label` `{"state": "unknown", "basis": "driver.end"}` so
  the kill is not scored.

### 2. `exit` — written by the recorder

`{"kind": "exit", "name": "exit", "data": {"exitCode": 0}}`: from here to the
end of the recording the true state is `done` (exit code 0) or `failed`
(non-zero). Exception: if the current label is `unknown` (see `driver.end`
above) it stays `unknown`. `exitCode: null` leaves the state unchanged.

### 3. Raw evidence events (kept, not labels by themselves)

These do not set the true state; they are the audit trail behind the labels
and the input of the `hooks` / `screen+hooks` replay modes.

- `kind: "hook"`: `name` = the CLI's hook event name (`PreToolUse`, `Stop`,
  ...), `data` = the RAW hook payload exactly as the CLI delivered it (the
  stdin JSON / argv), unmodified. The replay hands `data` to
  `normalize<Cli>Hook(payload, at)` from
  `services/attention/detector/hooks/<cli>.ts`.
- `kind: "transcript"`: `name` = transcript record type, `data` = the raw
  transcript line. Handed to `normalize<Cli>Transcript(payload, at)` if that
  export exists.
- `kind: "model"`: scripted model server events (`request`, `response-start`,
  `response-end`, `error`), `data` free-form.
- `kind: "driver"` with any other `name` (`step`, `driver-error`, ...): free-form notes.

If a hook is your basis for a label, write BOTH lines: the raw `hook` event
and the `label` (basis `hook.<Name>`).

## Metrics (see `lib/score.ts`)

All numbers are per tier (`real-model`, `scripted-model`, `no-login`); tiers
are never summed. Only `real-model` counts toward the product targets.

- **Agreement (strict)**: seconds where detected state == true state, over
  all labelled seconds (true state not `unknown`).
- **Agreement (2 s grace)**: same, but the first 2 s after each true
  transition are counted as agreeing whatever the detector says.
- **False "needs you"**: detector transitions INTO `waiting` (inside labelled
  time) with no true `waiting` anywhere within ±2 s of the transition; count
  and per 1,000 agent-hours.
- **Missed waiting**: share of true `waiting` intervals at least 1 s long
  during which the detector never said `waiting`.
- **Delay**: for each true transition, time until the detector is in the new
  state (0 if it already is); transitions the detector never matches before
  the next true transition are counted as unmatched and excluded from the
  percentiles. Median and p95, per target state.
- **Confusion**: seconds of (true state, detected state).

## What "screen" mode sees: the terminal state protocol (OSC 7501)

Some CLIs report their own state to the terminal they draw in:
`ESC ] 7501 ; state=working|blocked|done|idle|error[:app=…][:kind=…][:msg=<base64>]`
terminated by BEL or ST (in the corpus: Codex >= 0.172, Qwen Code, Crush,
Copilot CLI). The report is part of the pty stream, so it belongs to what a
terminal can see without any plugin: `--mode screen` and `screen+hooks` feed
it to the detector, through the same xterm OSC handler the app's pty mirror
uses, at the time of the chunk that carried it (`lib/replay.ts`). The parser
and its hold times live in `services/attention/detector/terminal-state.ts`.

Antigravity CLI (`agy`, `app=antigravity`) sends the reports only to a
terminal that answers its `OSC 7501 ; ?` check, or with `AGY_CLI_OSC7501=on`
in its environment. The recorder answers no terminal queries, so the
antigravity driver's `-osc` scenarios set the variable and its other
scenarios record the default (no reports).

`--terminal-state off` replays the rendered screen alone (results are saved
with a `-no-osc` suffix and carry a note), to show what the reports add and
to keep the screen adapters honest for versions that do not send them.
`--mode hooks` has no pty and never sees them.

## Host-load rule (`--max-load`)

A session recorded on an overloaded host has untrustworthy timing: the TUI
paints seconds late and hooks arrive late, so labels and screen disagree for
reasons that are not the detector's. The recorder writes a driver event
`machine-load` with `{ atStart, atEnd, cpus }` (1-minute load averages and
the CPU count). The bench skips a session when either value is above
`--max-load` times the CPU count (default `2`; `--max-load off` keeps
everything) and counts it in the header as
`host load > 2x CPUs (timing untrusted)`, like every other skip reason.

- The rule reads the recorder's host measurements only — never the screen,
  the labels or any detector output — so it cannot be used to drop sessions
  the detector gets wrong.
- Recordings made before `cpus` was recorded are judged against the CPU
  count of the machine running the bench (they were made on the same host).
- Sessions with no `machine-load` event are kept and counted in the header
  as `scored with host load unknown`.

## Ending a recording

`lib/recorder.ts` ends every session by killing the CLI's whole process
tree (`lib/kill-tree.ts`): descendants of the pty child, its process group
and session, and — on Linux — every process that inherited the recording's
marker environment variable, which also finds helpers that detached into a
session of their own. The same sweep runs when the CLI exits by itself.

## Real Codex sessions (`drivers/codex-real.ts`)

Tier `real-model`: the real `codex` binary, a ChatGPT login and a real model
(the cheapest listed one at low reasoning effort), one throwaway repo and one
private `CODEX_HOME` per session. The login is copied file to file from
`PHINGOO_CODEX_LOGIN_HOME` and deleted with the session's home; a recording
that contains an e-mail address or the account's ids is deleted instead of
kept. At most two sessions run at once and the run stops when Codex reports
a rate limit or `--max-used` percent of the usage window.

Labels (see `drivers/codex-real-session.ts`): `working` = the driver's Enter
plus Codex's `UserPromptSubmit` hook; `waiting` = the `PermissionRequest`
hook; `done` = the `Stop` hook, or the driver's Esc confirmed by
`turn_aborted` in the rollout; `failed` = the rollout's `task_complete` for a
turn whose `Stop` hook never ran (forced with a model name the API refuses).
Turn-level rollout records are kept as `kind: "transcript"` events and feed
`normalizeCodexTranscript` in the `hooks` / `screen+hooks` modes.

## Baseline

`--detector legacy-last | legacy-shipped` scores the old regex classifier
(`classifyOutput`) on the same recordings; see `lib/legacy.ts`.

## Held-out

`--split heldout` prints scores only; `--misses` is refused there.
