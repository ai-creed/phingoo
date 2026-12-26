# Attention detector — hooks, external sessions, plugins, standalone notifier

Companion to `2026-12-25-attention-detector-design.md`. Covers the parts of
the attention detector that live outside a Phingoo terminal: how agent hooks
reach the app, how they are installed, how sessions in other terminals are
found, and the two ways to use the detector without the app's own install
step (marketplace plugins, `phingoo-notify`).

## 1. Transport: an append-only spool, not a socket

A hook is a one-line `sh` command (`services/attention/hook-command.ts`) that
appends `{ts, cli, event, tsid, payload}` to
`~/.phingoo/attention/spool/<cli>.jsonl` (`PHINGOO_ATTENTION_DIR` overrides
the directory). The app tails the directory (`spool.ts`, `hook-receiver.ts`).

Why a file: it works when the app is closed (no failed hook, no connection
timeout inside the agent's turn), needs no port and no dependency, is the
same for agents started in any terminal, and is loopback-only by
construction — nothing listens anywhere. Latency is the file-watch delay
(milliseconds; a 500 ms poll backs it up).

Hook guarantees, each executed in `tests/unit/attention/hook-command.test.ts`:
always exit 0; nothing on stdout (Gemini CLI: the `{}` it requires); one line
per event; payload capped at 64 KB (a cut payload still yields a routable
event); file rotated to `.1` at 4 MB; silent when the spool is unwritable.

`tsid` is `PHINGOO_TERMINAL_SESSION_ID`, which every app terminal already
exports: a hook that ran inside a Phingoo terminal is routed to exactly that
session. Otherwise the event is routed by working directory, and an agent
with no Phingoo pty becomes an **external session**.

The spool is not in Electron's `userData` on purpose: the path must be
computable by a shell one-liner and by marketplace plugins that know nothing
about the app.

## 2. Installer (`services/attention/hook-installer/`)

| CLI         | File(s) written                                   | Format checked against                                                             |
| ----------- | ------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Claude Code | `~/.claude/settings.json` (`hooks`)               | real Claude Code 2.1.358: settings accepted, hooks observed firing                 |
| Codex       | `~/.codex/config.toml` (`notify`), `~/.codex/hooks.json` | real Codex 0.180.0: `notify` observed firing and chaining; `hooks.json` parsed (see below) |
| Gemini CLI  | `~/.gemini/settings.json` (`hooks`)               | docs bundled in `@google/gemini-cli` 0.74.1; not run                               |
| Qwen Code   | `~/.qwen/settings.json` (`hooks`)                 | docs bundled in `@qwen-code/qwen-code` 0.31.1; not run                             |

Not supported because no user-level hook format could be verified from the
installed package: GitHub Copilot CLI, Cursor CLI, Factory Droid, Amp. opencode
is covered by its plugin (section 4), not by the installer.

Rules: idempotent; additive (user hooks, unknown keys and key order kept; a
user's Codex `notify` is chained, not replaced); our entries are recognized
by the `phingoo-attention-hook` tag in the command; a backup before every
write; a file that does not parse is reported and left untouched; dry-run
returns the diff. Uninstall restores the original bytes when the file is
still exactly what the installer wrote (restore point: sha256 + backup);
otherwise it removes exactly the tagged entries.

Known limits:

- JSON files are re-serialized with their own indent on install, so a
  hand-inlined object is expanded (visible in the dry-run diff). JSONC files
  (comments) are refused rather than rewritten.
- Claude Code validates `settings.json`, so event names newer than the
  installed version are not written (`CLAUDE_VERSIONED_EVENTS`). The 2.1.0
  floor for `PermissionRequest` / `PostToolUseFailure` is from release notes
  that could not be re-checked offline; 2.1.358 is the version actually run.
- Codex does not run new lifecycle hooks until the user has reviewed them
  (`/hooks`); in a non-interactive `codex exec` they did not fire. `notify`
  needs no review. After the review Codex writes trust hashes into
  `config.toml`, so a later uninstall takes the "remove our entries" path.
- The hook needs a POSIX `sh`; Windows without Git Bash / WSL is not covered.

## 3. External sessions (`external-session-watcher.ts`, `transcript/`)

Sessions outside Phingoo are discovered from spool events and from transcript
files under the usage scanner's provider roots (Claude Code
`~/.claude/projects/**.jsonl`, Codex `~/.codex/sessions/**/rollout-*.jsonl`).
Parsers are pure (`transcript/<cli>.ts`: line -> `AgentSignal`).

Known limit, stated in the parsers and their tests: **a permission prompt is
not in the transcript while it is open.** Claude Code writes the `tool_use`
line before the prompt and the `tool_result` after the answer; Codex does not
persist approval requests at all (`codex-rs/rollout/src/policy.rs`). From a
transcript alone, "waiting for approval" looks like "tool running". Only
hooks (or a screen) see it. Tools whose purpose is to ask (`AskUserQuestion`,
`ExitPlanMode`, Codex `request_user_input`) are the exception.

A session with no event for 30 minutes is dropped: a killed agent says
nothing, and a stale "needs you" is a false one.

## 3a. In the app (wiring)

`electron/main/attention-ipc.ts` constructs, next to the detector service:

- **`AttentionHookHost`** (`attention-hook-host.ts`) — owns the lifecycle of
  the `HookReceiver` (sink = the detector service) and of an
  `ExternalSessionWatcher` fed by the receiver's `onEvent`. It runs while
  `attention.detector` is `screen` and stops (and every external verdict is
  withdrawn) in `legacy`; a fresh watcher is built per start. Idle cost: one
  `fs.watch` on the spool directory plus a 1 s safety poll (a readdir and a
  stat per spool file), a 1 s poll over transcripts changed in the last ten
  minutes only, and a transcript discovery walk every 30 s. Only events
  written after the app started are read. In an e2e run it starts only when
  `PHINGOO_ATTENTION_DIR` is set, and then reads no transcripts.
- **Routing.** A hook that carries `PHINGOO_TERMINAL_SESSION_ID` goes to
  that terminal's detector. Otherwise it is routed by directory to the one
  tracked agent terminal there that runs the same CLI. Everything else is an
  external session — unless the app's own terminals already cover that
  directory and CLI (`AttentionDetectorService.ownsAgentAt`), which is how a
  transcript written by an in-app agent without hooks is kept from being
  listed twice.
- **`ExternalAttentionRouter`** (`external-attention-router.ts`) — every
  external session goes to the notifier (key `external:<cli>:<id>`, no
  terminal to focus) and the diagnostics log. Its directory is matched, in
  main, against the worktrees of the registered workspaces
  (`resolveWorktreeForCwd`, deepest match; an unmatched directory is retried
  after 60 s). On a match the renderer gets `attention/externalVerdict` for
  that worktree — the most urgent of the external agents there (waiting >
  failed > working > done) and their count.
- **Renderer.** `session/reportExternalDetectorVerdict` stores it as the
  worktree session's own `detector` reason, summary `"external <Agent>:
  <detail>"`. The sidebar treats it like the process-level detector reason:
  `waiting` neither ages out nor is acknowledged by looking; `ready`/`failed`
  are acknowledged by selecting the worktree; while a workflow runs it may
  only show `active`. No panel and no row of its own.

### Installing from the app

Settings → Attention → **Agent hooks (optional)**: one row per supported CLI
that is set up on this machine (its config directory exists), with its status
(`installed` / `not installed` / `cannot parse`) and three actions —
**Preview changes** (a real dry run; shows the files and the line diff),
**Install** (or **Update** when a newer event set is available) and
**Remove**. Nothing is written unless one of the last two is pressed; there
is no install at startup. `HookInstallService` (`hook-install-service.ts`)
wraps the installer per CLI; the IPC carries a CLI id and an action only.
The installed Claude Code version is read once per app run with
`claude --version`; when the GUI process cannot find the binary the base
event set is written (no `PermissionRequest`; `Notification` still reports
permission prompts) and the row later offers **Update**.

## 4. Marketplace plugins (`agent-plugins/`)

Same hooks, delivered through each agent's plugin system; hook files are
generated from the installer's command builder
(`scripts/generate-agent-plugins.ts`) and a test fails on drift. Status per
bundle is in `agent-plugins/README.md`. Open decisions for the owner: licence
of the bundles (the app is FSL-1.1-ALv2; nothing was chosen), publisher
accounts, a plugin icon (Claude's validator warns without one).

## 5. Standalone notifier (`tools/phingoo-notify/`)

`phingoo-notify run -- <agent>` (pty wrap + headless xterm + the same
detector and notification policy as the app), `watch` (spool + transcripts),
`install-hooks | uninstall-hooks [--dry-run]`, `status`. Bundled with esbuild
(`pnpm build:notify`); runs without Electron.

## 6. Scope note

AGENTS.md lists "vendor-specific or push-direction agent API integrations" as
deferred scope. Hooks are the agent-pull direction (the agent's own runner
executes a local command; the app calls no vendor API), but writing into
other tools' user configuration is new for this product and is why the
installer is explicit, reversible and dry-runnable. It should be opt-in in
the UI.
